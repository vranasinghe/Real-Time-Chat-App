// UPG-08: Persistent notification service, E2EE-safe payload builder, device management,
// preferences, and transactional outbox enqueuer.
//
// E2EE PRIVACY INVARIANT:
//   Default notification & push payloads NEVER include decrypted message text, attachment keys,
//   private photos, or sensitive profile information. Only generic text and authorized internal
//   deep links are persisted or transmitted to push providers.

const crypto = require("node:crypto");
const db = require("../db");
const logger = require("../logger");
const { notBlocked } = require("../memberSafety");

const NOTIFICATION_TYPES = Object.freeze([
  "new_message",
  "new_match",
  "new_like",
  "incoming_call",
  "missed_call",
  "private_photo_share",
  "security_alert",
  "moderation_update",
]);
const NOTIFICATION_TYPE_SET = new Set(NOTIFICATION_TYPES);

const DEFAULT_PREFS = Object.freeze({
  new_message: true,
  new_match: true,
  new_like: true,
  calls: true,
  private_photo_share: true,
  security_alert: true,
  moderation_update: true,
  push_enabled: true,
  web_push_enabled: false,
  quiet_mode: false,
  show_previews: false, // Default FALSE for E2EE privacy
});

const PREF_KEYS = Object.keys(DEFAULT_PREFS);
const ALLOWED_DEEP_LINK_RE = /^\/(chat-thread|notifications|\(tabs\)\/likes|\(tabs\)\/chat|profile\/privacy-account|profile\/notifications|profile\/message-security|call\/audio|call\/video)(\?[a-zA-Z0-9_=&%-]{0,200})?$/;

function sanitizeDeepLink(raw) {
  if (typeof raw !== "string") return "/notifications";
  const trimmed = raw.trim().slice(0, 300);
  return ALLOWED_DEEP_LINK_RE.test(trimmed) ? trimmed : "/notifications";
}

/**
 * Pure E2EE-safe content builder: produces generic copy and validates deep link so
 * private message plaintext, attachment keys, or private photos can NEVER leak into push payloads.
 */
function buildSafeNotificationContent({ type, messageKind = "text", deepLink, actorName = null, customCode = null }) {
  const safeLink = sanitizeDeepLink(deepLink);
  const safeActor = typeof actorName === "string" && actorName.trim() ? actorName.trim().slice(0, 48) : null;

  switch (type) {
    case "new_message":
      return {
        title: safeActor ? `New message from ${safeActor}` : "New message",
        body:
          messageKind === "voice"
            ? "Sent you an encrypted voice message"
            : messageKind === "image"
            ? "Sent you an encrypted photo"
            : "Sent you an encrypted message",
        deep_link: safeLink,
      };
    case "new_match":
      return {
        title: "New mutual match!",
        body: safeActor ? `You and ${safeActor} matched — start a conversation.` : "You have a new mutual match!",
        deep_link: safeLink,
      };
    case "new_like":
      return {
        title: "New like",
        body: "Someone liked your profile on Dateza.",
        deep_link: safeLink === "/notifications" ? "/(tabs)/likes" : safeLink,
      };
    case "incoming_call":
      return {
        title: "Incoming call",
        body: safeActor ? `${safeActor} is calling you.` : "You have an incoming call.",
        deep_link: safeLink,
      };
    case "missed_call":
      return {
        title: "Missed call",
        body: safeActor ? `You missed a call from ${safeActor}.` : "You have a missed call.",
        deep_link: safeLink,
      };
    case "private_photo_share":
      return {
        title: "Private photos shared",
        body: safeActor ? `${safeActor} shared private photos with you.` : "A match shared private photos with you.",
        deep_link: safeLink,
      };
    case "security_alert":
      return {
        title: "Account security alert",
        body:
          customCode === "password_changed"
            ? "Your Dateza password was changed. Review your sessions if this wasn't you."
            : customCode === "sessions_revoked"
            ? "All devices were signed out of your Dateza account."
            : "Important security activity occurred on your Dateza account.",
        deep_link: "/profile/privacy-account",
      };
    case "moderation_update":
      return {
        title: "Account & safety update",
        body:
          customCode === "appeal_overturned"
            ? "Your safety appeal was reviewed and overturned."
            : customCode === "appeal_upheld"
            ? "Your safety appeal has been reviewed by staff."
            : "There is an important update regarding your account or moderation status.",
        deep_link: "/profile/privacy-account",
      };
    default:
      return {
        title: "Dateza notification",
        body: "Open Dateza to view your update.",
        deep_link: "/notifications",
      };
  }
}

function isTypeEnabledInPrefs(type, prefs) {
  const p = { ...DEFAULT_PREFS, ...(prefs || {}) };
  if (type === "security_alert" || type === "moderation_update") return true; // Critical alerts never silenced in-app
  if (type === "incoming_call" || type === "missed_call") return p.calls !== false;
  return p[type] !== false;
}

function shouldEnqueuePushForPrefs(type, prefs) {
  const p = { ...DEFAULT_PREFS, ...(prefs || {}) };
  if (!p.push_enabled && !p.web_push_enabled) return false;
  if (type === "security_alert" || type === "moderation_update") return true;
  if (p.quiet_mode) return false;
  return isTypeEnabledInPrefs(type, p);
}

async function getPreferences(userId, query = db.query) {
  const { rows } = await query("SELECT * FROM notification_preferences WHERE user_id = $1", [userId]);
  if (!rows[0]) return { ...DEFAULT_PREFS };
  const out = {};
  for (const k of PREF_KEYS) out[k] = typeof rows[0][k] === "boolean" ? rows[0][k] : DEFAULT_PREFS[k];
  return out;
}

function validatePreferencesPatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Send a JSON object of notification preferences." };
  }
  const patch = {};
  for (const [key, val] of Object.entries(body)) {
    if (!PREF_KEYS.includes(key)) return { error: `Unknown preference: ${key}` };
    if (typeof val !== "boolean") return { error: `${key} must be a boolean.` };
    patch[key] = val;
  }
  if (Object.keys(patch).length === 0) return { error: "Provide at least one preference to update." };
  return { patch };
}

async function updatePreferences(userId, patch, query = db.query) {
  const current = await getPreferences(userId, query);
  const next = { ...current, ...patch };
  await query(
    `INSERT INTO notification_preferences
       (user_id, new_message, new_match, new_like, calls, private_photo_share,
        security_alert, moderation_update, push_enabled, web_push_enabled, quiet_mode, show_previews, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       new_message = EXCLUDED.new_message,
       new_match = EXCLUDED.new_match,
       new_like = EXCLUDED.new_like,
       calls = EXCLUDED.calls,
       private_photo_share = EXCLUDED.private_photo_share,
       security_alert = EXCLUDED.security_alert,
       moderation_update = EXCLUDED.moderation_update,
       push_enabled = EXCLUDED.push_enabled,
       web_push_enabled = EXCLUDED.web_push_enabled,
       quiet_mode = EXCLUDED.quiet_mode,
       show_previews = EXCLUDED.show_previews,
       updated_at = NOW()`,
    [
      userId,
      next.new_message,
      next.new_match,
      next.new_like,
      next.calls,
      next.private_photo_share,
      next.security_alert,
      next.moderation_update,
      next.push_enabled,
      next.web_push_enabled,
      next.quiet_mode,
      next.show_previews,
    ]
  );
  return next;
}

/**
 * Transactional notification & outbox writer.
 * Call INSIDE the same PostgreSQL transaction (`q`) as the business mutation so a rolled-back
 * transaction NEVER emits a phantom notification, and a committed transaction ALWAYS persists
 * an outbox row for durable worker delivery.
 */
async function enqueueNotification(
  query,
  {
    userId,
    type,
    actorId = null,
    actorName = null,
    entityId = null,
    deepLink = "/notifications",
    dedupeKey = null,
    messageKind = "text",
    customCode = null,
    metadata = {},
    skipPush = false,
  }
) {
  if (!userId || !NOTIFICATION_TYPE_SET.has(type)) return null;
  if (actorId && actorId === userId) return null;

  // Never create notifications from a blocked member
  if (actorId) {
    const allowed = await query(`SELECT 1 WHERE ${notBlocked("$1", "$2")}`, [userId, actorId]);
    if (!allowed.rowCount) return null;
  }

  // Skip demo recipients for persistent outbox noise unless explicitly needed
  const recipient = (await query("SELECT is_demo FROM profiles WHERE id = $1", [userId])).rows[0];
  if (!recipient) return null;

  const prefs = await getPreferences(userId, query);
  if (!isTypeEnabledInPrefs(type, prefs)) return null;

  const content = buildSafeNotificationContent({ type, messageKind, deepLink, actorName, customCode });
  const id = crypto.randomUUID();
  const safeMeta = {};
  if (metadata && typeof metadata === "object") {
    if (typeof metadata.match_id === "string") safeMeta.match_id = metadata.match_id.slice(0, 128);
    if (typeof metadata.message_id === "number") safeMeta.message_id = metadata.message_id;
    if (typeof metadata.appeal_id === "string") safeMeta.appeal_id = metadata.appeal_id.slice(0, 128);
  }

  const inserted = await query(
    `INSERT INTO notifications (id, user_id, type, title, body, deep_link, actor_id, entity_id, dedupe_key, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id, user_id, type, title, body, deep_link, actor_id, entity_id, metadata, read_at, created_at`,
    [id, userId, type, content.title, content.body, content.deep_link, actorId, entityId ? String(entityId).slice(0, 255) : null, dedupeKey, JSON.stringify(safeMeta)]
  );
  const notification = inserted.rows[0];
  if (!notification) return null; // Duplicate dedupe_key: idempotently ignored!

  const shouldPush = !skipPush && !recipient.is_demo && shouldEnqueuePushForPrefs(type, prefs);
  const outboxPayload = {
    notification_id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    deep_link: notification.deep_link,
  };

  await query(
    `INSERT INTO notification_outbox (id, notification_id, user_id, event_type, dedupe_key, payload, status)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      crypto.randomUUID(),
      notification.id,
      userId,
      type,
      dedupeKey ? `outbox:${dedupeKey}` : null,
      JSON.stringify(outboxPayload),
      shouldPush ? "pending" : "skipped",
    ]
  );

  return notification;
}

async function registerDevice({ userId, platform, provider, pushToken, subscription = null, deviceLabel = null }, query = db.query) {
  if (!["ios", "android", "web"].includes(platform)) return { error: "platform must be ios, android, or web." };
  if (!["expo", "web_push"].includes(provider)) return { error: "provider must be expo or web_push." };
  if (provider === "expo" && platform === "web") {
    return { error: "Expo native push tokens are only supported on ios and android. Use web_push on web." };
  }
  const token = typeof pushToken === "string" ? pushToken.trim() : "";
  if (token.length < 10 || token.length > 2048) return { error: "Valid push_token is required." };

  if (provider === "web_push") {
    if (!subscription || typeof subscription.endpoint !== "string" || !subscription.endpoint.startsWith("https://")) {
      return { error: "Web Push registration requires a valid https subscription object." };
    }
  }

  // Upsert per (user_id, provider, push_token): supports multiple devices AND idempotent token refresh.
  const { rows } = await query(
    `INSERT INTO push_devices (id, user_id, platform, provider, push_token, subscription, device_label, disabled_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NULL, NOW())
     ON CONFLICT (user_id, provider, push_token)
     DO UPDATE SET
       platform = EXCLUDED.platform,
       subscription = EXCLUDED.subscription,
       device_label = COALESCE(EXCLUDED.device_label, push_devices.device_label),
       disabled_at = NULL,
       last_seen_at = NOW()
     RETURNING id, platform, provider, device_label, last_seen_at, created_at`,
    [
      crypto.randomUUID(),
      userId,
      platform,
      provider,
      token,
      subscription ? JSON.stringify(subscription) : null,
      typeof deviceLabel === "string" ? deviceLabel.trim().slice(0, 120) : null,
    ]
  );
  return { device: rows[0] };
}

async function disableDeviceByToken(userId, pushToken, query = db.query) {
  if (!userId || !pushToken) return 0;
  const r = await query(
    "UPDATE push_devices SET disabled_at = NOW() WHERE user_id = $1 AND push_token = $2 AND disabled_at IS NULL",
    [userId, String(pushToken).trim()]
  );
  return r.rowCount;
}

async function disableAllUserDevices(userId, query = db.query) {
  if (!userId) return 0;
  try {
    const r = await query(
      "UPDATE push_devices SET disabled_at = NOW() WHERE user_id = $1 AND disabled_at IS NULL",
      [userId]
    );
    return r.rowCount;
  } catch (err) {
    logger.warn("disableAllUserDevices failed", { message: err?.message });
    return 0;
  }
}

module.exports = {
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_SET,
  DEFAULT_PREFS,
  PREF_KEYS,
  sanitizeDeepLink,
  buildSafeNotificationContent,
  isTypeEnabledInPrefs,
  shouldEnqueuePushForPrefs,
  getPreferences,
  validatePreferencesPatch,
  updatePreferences,
  enqueueNotification,
  registerDevice,
  disableDeviceByToken,
  disableAllUserDevices,
};
