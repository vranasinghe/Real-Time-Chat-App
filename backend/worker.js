// UPG-08: Standalone Durable Background Worker Process (`node worker.js`).
//
// Runs independently of the HTTP/web process so time-sensitive notification delivery,
// media/voice expiry cleanup, demo room expiry, and approved retention tasks continue
// running reliably even when a web dyno/process sleeps or restarts.
//
// Multi-instance safety:
//  - `notification_outbox` uses row-level `FOR UPDATE SKIP LOCKED` + stale-lock recovery.
//  - Periodic maintenance jobs use PostgreSQL advisory locks (`pg_try_advisory_xact_lock`)
//    so concurrent worker replicas never duplicate cleanup work.
//  - Every job execution is recorded in `background_job_runs`.

const config = require("./config");
const db = require("./db");
const logger = require("./logger");
const demo = require("./demo");
const media = require("./media");
const voiceNotes = require("./voiceNotes");
const privatePhotos = require("./privatePhotos");
const accountLifecycle = require("./accountLifecycle");
const recommendationEvents = require("./recommendationEvents");
const riskEngine = require("./safety/riskEngine");
const callService = require("./calls/service");
const { processOutboxBatch } = require("./notifications/outboxWorker");
const metrics = require("./infra/metrics");

const WORKER_ID = `worker-${process.env.RENDER_INSTANCE_ID || process.pid}`;
// Stable 64-bit PostgreSQL advisory lock key for periodic maintenance deduplication across replicas
const MAINTENANCE_LOCK_KEY = 847291043;

async function runTrackedJob(jobName, workerId, fn) {
  const started = (
    await db.query(
      `INSERT INTO background_job_runs (job_name, worker_id, status)
       VALUES ($1, $2, 'running') RETURNING id`,
      [jobName, workerId]
    )
  ).rows[0];

  try {
    const result = await fn();
    const processed =
      Number(result?.processed ?? result?.claimed ?? result?.deleted ?? result?.purged ?? result?.notes ?? result?.media ?? 0) || 0;
    await db.query(
      `UPDATE background_job_runs
       SET status = 'ok', processed_count = $2, details = $3::jsonb, finished_at = NOW()
       WHERE id = $1`,
      [started.id, processed, JSON.stringify(result || {})]
    );
    metrics.recordWorkerJob(jobName, "ok");
    return { ok: true, jobName, processed, details: result || {} };
  } catch (err) {
    await db.query(
      `UPDATE background_job_runs
       SET status = 'error', details = $2::jsonb, finished_at = NOW()
       WHERE id = $1`,
      [started.id, JSON.stringify({ error: err?.message || String(err) })]
    ).catch(() => {});
    metrics.recordWorkerJob(jobName, "error");
    logger.error(`background job ${jobName} failed`, err);
    return { ok: false, jobName, error: err?.message };
  }
}

async function withAdvisoryLock(lockKey, fn) {
  const client = await db.pool.connect();
  let acquired = false;
  try {
    const res = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [lockKey]);
    acquired = Boolean(res.rows[0]?.locked);
    if (!acquired) return { skipped: true, reason: "advisory_lock_held" };
    return { skipped: false, result: await fn() };
  } finally {
    if (acquired) {
      await client.query("SELECT pg_advisory_unlock($1)", [lockKey]).catch(() => {});
    }
    client.release();
  }
}

async function inspectDeadLetters({ limit = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const { rows } = await db.query(
    `SELECT id, notification_id, user_id, attempts, max_attempts, last_error, created_at, updated_at
     FROM notification_outbox
     WHERE status = 'dead_letter'
     ORDER BY updated_at DESC
     LIMIT $1`,
    [safeLimit]
  );
  return rows;
}

async function purgeExpiredReportEvidence() {
  const res = await db.query(
    `UPDATE user_reports
     SET evidence = jsonb_build_object('purged', true, 'purged_at', NOW(), 'reason', 'retention_expired'),
         evidence_purged_at = NOW(),
         private_photo_id = NULL
     WHERE reviewed_at IS NOT NULL
       AND evidence_purged_at IS NULL
       AND evidence_expires_at IS NOT NULL
       AND evidence_expires_at <= NOW()`
  );
  return { purged_reports: res.rowCount };
}

/**
 * Executes one complete durable background cycle (used by both the standing worker loop
 * and automated integration tests).
 */
async function runSingleWorkerCycle(workerId = WORKER_ID, { io = null } = {}) {
  const outbox = await runTrackedJob("notification_outbox", workerId, () => processOutboxBatch(workerId));
  const mediaCleanup = await runTrackedJob("expired_media_cleanup", workerId, async () => {
    const m = await media.cleanupExpiredMedia(io);
    const v = await voiceNotes.cleanupExpiredVoiceNotes(io);
    return { media: m.media, messages: m.messages, voice_notes: v.notes, voice_messages: v.messages, processed: m.media + v.notes };
  });
  const demoCleanup = await runTrackedJob("expired_demo_cleanup", workerId, async () => {
    const d = await demo.cleanupExpiredRooms(io);
    return { ...(d || {}), processed: Number(d?.rooms || d?.deleted || 0) };
  });
  const retention = await runTrackedJob("retention_purge", workerId, async () => {
    const photos = await privatePhotos.purgeReviewedPhotos();
    const expiredGrants = await privatePhotos.purgeExpiredGrants();
    const deletions = await accountLifecycle.purgeExpiredDeletions(io);
    const rec = await recommendationEvents.purgeExpiredRecommendationEvents();
    const risk = await riskEngine.cleanupExpiredRiskSignals();
    const reports = await purgeExpiredReportEvidence();
    const staleCalls = await callService.cleanupStaleCalls(io);
    return {
      private_photos: photos,
      expired_private_photo_grants: expiredGrants,
      account_deletions: deletions,
      recommendation_events: rec,
      risk_signals: risk,
      report_evidence: reports,
      stale_calls: staleCalls,
      processed: (risk.deleted || 0) + (reports.purged_reports || 0) + (staleCalls.processed || 0) + (expiredGrants || 0),
    };
  });

  return { outbox, mediaCleanup, demoCleanup, retention };
}

async function startWorker() {
  config.validate();
  await db.initDb();
  logger.info("durable background worker started", { workerId: WORKER_ID });

  let inflight = null;
  let shuttingDown = false;
  const runSafe = (fn) => {
    if (shuttingDown || inflight) return inflight;
    inflight = Promise.resolve()
      .then(fn)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const tickOutbox = () =>
    runSafe(() => runTrackedJob("notification_outbox", WORKER_ID, () => processOutboxBatch(WORKER_ID)));

  const tickMaintenance = () =>
    runSafe(() => withAdvisoryLock(MAINTENANCE_LOCK_KEY, () => runSingleWorkerCycle(WORKER_ID)));

  await tickMaintenance();

  const outboxIntervalMs = Math.max(1000, parseInt(process.env.OUTBOX_POLL_MS, 10) || 2500);
  const maintenanceIntervalMs = Math.max(10000, parseInt(process.env.MAINTENANCE_POLL_MS, 10) || 30000);

  const t1 = setInterval(() => void tickOutbox(), outboxIntervalMs);
  const t2 = setInterval(() => void tickMaintenance(), maintenanceIntervalMs);

  const shutdown = async (sig) => {
    shuttingDown = true;
    logger.info("worker shutting down gracefully", { sig, workerId: WORKER_ID });
    clearInterval(t1);
    clearInterval(t2);
    if (inflight) {
      await inflight.catch(() => {});
    }
    await db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (require.main === module) {
  startWorker().catch((err) => {
    logger.error("worker fatal startup error", err);
    process.exit(1);
  });
}

module.exports = {
  runTrackedJob,
  runSingleWorkerCycle,
  purgeExpiredReportEvidence,
  withAdvisoryLock,
  inspectDeadLetters,
  MAINTENANCE_LOCK_KEY,
};
