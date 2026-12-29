// UPG-08: Transactional Notification Outbox Worker.
//
// Features:
//  - Atomic `FOR UPDATE SKIP LOCKED` batch claiming (safe across multiple concurrent workers)
//  - Stale-lock crash recovery: re-claims `processing` rows whose `locked_at` expired
//  - Exponential backoff (`5s * 2^(attempt-1)`, capped at 30 minutes)
//  - Dead-letter transition after `max_attempts`
//  - Traceable `notification_delivery_attempts` audit row for every device attempt
//  - Automatic disabling of stale/invalid tokens (`DeviceNotRegistered` / HTTP 410)
//  - Live re-check of blocks, account eligibility, and notification preferences at delivery time

const db = require("../db");
const logger = require("../logger");
const { notBlocked } = require("../memberSafety");
const { getPreferences, shouldEnqueuePushForPrefs } = require("./service");
const { getPushProvider } = require("./pushProviders");
const metrics = require("../infra/metrics");

const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 30 * 60 * 1000;
const DEFAULT_STALE_LOCK_SECONDS = 120;

function computeBackoffMs(attempts, baseMs = BASE_BACKOFF_MS, maxMs = MAX_BACKOFF_MS) {
  const n = Math.max(1, Number(attempts) || 1);
  return Math.min(maxMs, baseMs * Math.pow(2, n - 1));
}

/**
 * Claims up to `limit` due outbox rows atomically, including recovering rows stuck in
 * `processing` from a crashed worker past `staleLockSeconds`.
 */
async function claimOutboxBatch(workerId, { limit = 25, staleLockSeconds = DEFAULT_STALE_LOCK_SECONDS } = {}) {
  return db.withTransaction(async (q) => {
    const { rows } = await q(
      `WITH due AS (
         SELECT id
         FROM notification_outbox
         WHERE (status = 'pending' AND next_attempt_at <= NOW())
            OR (status = 'processing' AND locked_at < NOW() - ($3 || ' seconds')::interval)
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE notification_outbox o
       SET status = 'processing',
           locked_by = $1,
           locked_at = NOW(),
           updated_at = NOW()
       FROM due
       WHERE o.id = due.id
       RETURNING o.*`,
      [workerId, limit, String(staleLockSeconds)]
    );
    return rows;
  });
}

async function processOutboxItem(item, workerId) {
  const attemptNumber = item.attempts + 1;

  // Re-check recipient account status, actor block status, and current notification preferences
  const notif = (await db.query("SELECT actor_id, type FROM notifications WHERE id = $1", [item.notification_id])).rows[0];
  if (!notif) {
    await db.query("UPDATE notification_outbox SET status = 'skipped', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE id = $1", [item.id]);
    return { status: "skipped", reason: "notification_deleted" };
  }

  if (notif.actor_id) {
    const ok = await db.query(`SELECT 1 WHERE ${notBlocked("$1", "$2")}`, [item.user_id, notif.actor_id]);
    if (!ok.rowCount) {
      await db.query("UPDATE notification_outbox SET status = 'skipped', last_error = 'actor_blocked', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE id = $1", [item.id]);
      return { status: "skipped", reason: "actor_blocked" };
    }
  }

  const prefs = await getPreferences(item.user_id);
  if (!shouldEnqueuePushForPrefs(notif.type, prefs)) {
    await db.query("UPDATE notification_outbox SET status = 'skipped', last_error = 'disabled_by_preferences', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE id = $1", [item.id]);
    return { status: "skipped", reason: "disabled_by_preferences" };
  }

  const devices = (
    await db.query(
      `SELECT id, platform, provider, push_token, subscription
       FROM push_devices
       WHERE user_id = $1 AND disabled_at IS NULL
       ORDER BY last_seen_at DESC`,
      [item.user_id]
    )
  ).rows;

  if (devices.length === 0) {
    await db.query(
      `INSERT INTO notification_delivery_attempts
         (outbox_id, notification_id, device_id, provider, attempt_number, status, error_code, error_message)
       VALUES ($1, $2, NULL, 'none', $3, 'skipped', 'no_active_devices', 'User has no active push devices registered')`,
      [item.id, item.notification_id, attemptNumber]
    );
    await db.query(
      `UPDATE notification_outbox
       SET status = 'skipped', attempts = $2, last_error = 'no_active_devices', locked_by = NULL, locked_at = NULL, updated_at = NOW()
       WHERE id = $1`,
      [item.id, attemptNumber]
    );
    return { status: "skipped", reason: "no_active_devices" };
  }

  let anySent = false;
  let anyRetryable = false;
  let lastError = null;

  for (const device of devices) {
    const provider = getPushProvider(device.provider);
    if (!provider) {
      await db.query(
        `INSERT INTO notification_delivery_attempts
           (outbox_id, notification_id, device_id, provider, attempt_number, status, error_code, error_message)
         VALUES ($1, $2, $3, $4, $5, 'permanent_error', 'unknown_provider', 'Unknown push provider')`,
        [item.id, item.notification_id, device.id, device.provider, attemptNumber]
      );
      continue;
    }

    // Respect per-channel opt-in (web_push_enabled vs push_enabled)
    if (device.provider === "web_push" && !prefs.web_push_enabled) {
      await db.query(
        `INSERT INTO notification_delivery_attempts
           (outbox_id, notification_id, device_id, provider, attempt_number, status, error_code, error_message)
         VALUES ($1, $2, $3, $4, $5, 'skipped', 'web_push_disabled', 'Web push disabled in preferences')`,
        [item.id, item.notification_id, device.id, device.provider, attemptNumber]
      );
      continue;
    }

    const result = await provider.send({ device, payload: item.payload, workerId });
    await db.query(
      `INSERT INTO notification_delivery_attempts
         (outbox_id, notification_id, device_id, provider, attempt_number, status, provider_receipt_id, error_code, error_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        item.id,
        item.notification_id,
        device.id,
        device.provider,
        attemptNumber,
        result.status,
        result.receiptId || null,
        result.errorCode || null,
        result.errorMessage || null,
      ]
    );

    if (result.status === "sent") {
      anySent = true;
    } else if (result.status === "invalid_token") {
      await db.query("UPDATE push_devices SET disabled_at = NOW() WHERE id = $1", [device.id]);
      lastError = result.errorMessage || result.errorCode || "invalid_token";
    } else if (result.status === "retryable_error") {
      anyRetryable = true;
      lastError = result.errorMessage || result.errorCode || "retryable_error";
    } else {
      lastError = result.errorMessage || result.errorCode || result.status;
    }
  }

  if (anySent) {
    await db.query(
      `UPDATE notification_outbox
       SET status = 'delivered', attempts = $2, last_error = NULL, locked_by = NULL, locked_at = NULL, updated_at = NOW()
       WHERE id = $1`,
      [item.id, attemptNumber]
    );
    return { status: "delivered", attempts: attemptNumber };
  }

  if (anyRetryable && attemptNumber < item.max_attempts) {
    metrics.recordNotificationFailure();
    const delayMs = computeBackoffMs(attemptNumber);
    await db.query(
      `UPDATE notification_outbox
       SET status = 'pending',
           attempts = $2,
           next_attempt_at = NOW() + ($3 || ' milliseconds')::interval,
           last_error = $4,
           locked_by = NULL,
           locked_at = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [item.id, attemptNumber, String(delayMs), lastError]
    );
    return { status: "retry_scheduled", attempts: attemptNumber, delayMs };
  }

  const finalStatus = anyRetryable ? "dead_letter" : "skipped";
  if (finalStatus === "dead_letter") metrics.recordNotificationFailure();
  await db.query(
    `UPDATE notification_outbox
     SET status = $2, attempts = $3, last_error = $4, locked_by = NULL, locked_at = NULL, updated_at = NOW()
     WHERE id = $1`,
    [item.id, finalStatus, attemptNumber, lastError]
  );
  return { status: finalStatus, attempts: attemptNumber };
}

async function processOutboxBatch(workerId = `worker-${process.pid}`, opts = {}) {
  const claimed = await claimOutboxBatch(workerId, opts);
  const counts = { claimed: claimed.length, delivered: 0, retry_scheduled: 0, dead_letter: 0, skipped: 0, errors: 0 };
  for (const item of claimed) {
    try {
      const outcome = await processOutboxItem(item, workerId);
      if (outcome.status in counts) counts[outcome.status] += 1;
    } catch (err) {
      counts.errors += 1;
      logger.error("outbox item processing failed", err, { outboxId: item.id });
    }
  }
  return counts;
}

module.exports = {
  computeBackoffMs,
  claimOutboxBatch,
  processOutboxItem,
  processOutboxBatch,
  BASE_BACKOFF_MS,
  MAX_BACKOFF_MS,
};
