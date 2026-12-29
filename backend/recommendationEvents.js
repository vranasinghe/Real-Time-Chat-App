// Minimal, consent-aware recommendation interaction event collection (UPG-03).
//
// Privacy & governance invariants:
//   - Records ONLY minimal structured interaction metadata (impression, like, pass, super,
//     mutual_match, block, unmatch). NEVER collects or inspects private chat contents.
//   - Respects member consent (`privacy_settings.recommendation_personalization`).
//   - Strictly separates `real`, `demo`, and `synthetic` data via `data_source`.
//   - Prevents duplicates via per-actor idempotency key `UNIQUE(actor_id, event_key)`.
//   - Enforces configurable retention (`RECOMMENDATION_EVENT_RETENTION_DAYS`, default 90d).

const crypto = require("node:crypto");
const db = require("./db");
const logger = require("./logger");
const { RECOMMENDATION_VERSION } = require("./recommendations");
const { visibleTo } = require("./demoAudience");

const EVENT_SCHEMA_VERSION = "1";
const CLIENT_ALLOWED_TYPES = new Set(["impression"]);
const ALL_EVENT_TYPES = new Set([
  "impression",
  "like",
  "pass",
  "super",
  "mutual_match",
  "block",
  "unmatch",
]);
const ALLOWED_DATA_SOURCES = new Set(["real", "demo", "synthetic"]);
const MAX_BATCH_SIZE = 25;

function getRetentionDays() {
  const raw = parseInt(process.env.RECOMMENDATION_EVENT_RETENTION_DAYS, 10);
  if (!Number.isInteger(raw)) return 90;
  return Math.max(7, Math.min(365, raw));
}

function computeExpiresAt(now = new Date(), retentionDays = getRetentionDays()) {
  return new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);
}

function hasPersonalizationConsent(privacySettings) {
  if (!privacySettings || typeof privacySettings !== "object") return true;
  return privacySettings.recommendation_personalization !== false;
}

const VALID_ID = /^[A-Za-z0-9._:-]{1,255}$/;
const VALID_VERSION = /^[A-Za-z0-9._-]{1,32}$/;
const VALID_KEY = /^[A-Za-z0-9._:/-]{1,128}$/;

/**
 * Pure validation for a batch of client-submitted impression events.
 * Client endpoints may ONLY submit `impression` events; outcome events
 * (`like`, `pass`, `super`, `mutual_match`, `block`, `unmatch`) are recorded
 * authoritatively by the backend so clients cannot spoof outcomes.
 */
function validateClientEventBatch(body, actorId) {
  const rawEvents = Array.isArray(body?.events) ? body.events : body && typeof body === "object" ? [body] : null;
  if (!rawEvents || rawEvents.length === 0) {
    return { error: "Provide at least one recommendation event." };
  }
  if (rawEvents.length > MAX_BATCH_SIZE) {
    return { error: `At most ${MAX_BATCH_SIZE} events may be submitted per request.` };
  }

  const normalized = [];
  const seenKeys = new Set();

  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
      return { error: `Event at index ${i} must be a JSON object.` };
    }

    // Explicitly reject any attempt to send chat/message payloads
    if ("message" in ev || "body" in ev || "chat_text" in ev || "plaintext" in ev) {
      return { error: "Private message content is not permitted in recommendation events." };
    }

    const schemaVersion = ev.schema_version === undefined ? EVENT_SCHEMA_VERSION : String(ev.schema_version);
    if (schemaVersion !== EVENT_SCHEMA_VERSION) {
      return { error: `Unsupported event schema_version "${schemaVersion}". Expected "${EVENT_SCHEMA_VERSION}".` };
    }

    const eventType = typeof ev.event_type === "string" ? ev.event_type.trim() : "";
    if (!CLIENT_ALLOWED_TYPES.has(eventType)) {
      return { error: `Client endpoint only accepts impression events (got "${eventType}").` };
    }

    const candidateId = typeof ev.candidate_id === "string" ? ev.candidate_id.trim() : "";
    if (!VALID_ID.test(candidateId) || candidateId === actorId) {
      return { error: `Invalid candidate_id at index ${i}.` };
    }

    const recVersion = typeof ev.recommendation_version === "string" && VALID_VERSION.test(ev.recommendation_version.trim())
      ? ev.recommendation_version.trim()
      : RECOMMENDATION_VERSION;

    let rankPosition = null;
    if (ev.rank_position !== undefined && ev.rank_position !== null) {
      if (!Number.isInteger(ev.rank_position) || ev.rank_position < 0 || ev.rank_position > 500) {
        return { error: `rank_position must be an integer between 0 and 500 at index ${i}.` };
      }
      rankPosition = ev.rank_position;
    }

    let compatibilityScore = null;
    if (ev.compatibility_score !== undefined && ev.compatibility_score !== null) {
      if (!Number.isInteger(ev.compatibility_score) || ev.compatibility_score < 0 || ev.compatibility_score > 100) {
        return { error: `compatibility_score must be an integer between 0 and 100 at index ${i}.` };
      }
      compatibilityScore = ev.compatibility_score;
    }

    // Deterministic daily fallback key when client omits event_key (prevents noisy duplicates)
    const dayBucket = new Date().toISOString().slice(0, 10);
    const eventKey = typeof ev.event_key === "string" && ev.event_key.trim()
      ? ev.event_key.trim()
      : `imp:${recVersion}:${candidateId}:${dayBucket}`;
    if (!VALID_KEY.test(eventKey)) {
      return { error: `Invalid event_key at index ${i}.` };
    }

    if (seenKeys.has(eventKey)) continue;
    seenKeys.add(eventKey);

    normalized.push({
      schema_version: schemaVersion,
      event_key: eventKey,
      event_type: eventType,
      candidate_id: candidateId,
      recommendation_version: recVersion,
      rank_position: rankPosition,
      compatibility_score: compatibilityScore,
    });
  }

  return { events: normalized };
}

/**
 * Records validated impression events for an authenticated member.
 * Enforces consent, demo separation, candidate visibility, and duplicate suppression.
 */
async function recordClientImpressions({ actorId, isDemo, privacySettings, events, now = new Date() }) {
  if (!hasPersonalizationConsent(privacySettings)) {
    return { recorded: 0, deduplicated: 0, skipped_reason: "consent_disabled" };
  }

  const dataSource = isDemo ? "demo" : "real";
  const expiresAt = computeExpiresAt(now);
  let recorded = 0;
  let deduplicated = 0;

  const candidateIds = [...new Set(events.map((e) => e.candidate_id))];
  const visible = await db.query(
    `SELECT p.id FROM profiles p WHERE p.id = ANY($2::text[]) AND ${visibleTo("$1", "p")}`,
    [actorId, candidateIds]
  );
  const allowedIds = new Set(visible.rows.map((r) => r.id));

  for (const ev of events) {
    if (!allowedIds.has(ev.candidate_id)) continue;
    const ins = await db.query(
      `INSERT INTO recommendation_events
        (schema_version, event_key, actor_id, candidate_id, event_type, recommendation_version, rank_position, compatibility_score, data_source, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (actor_id, event_key) DO NOTHING
       RETURNING id`,
      [
        ev.schema_version,
        ev.event_key,
        actorId,
        ev.candidate_id,
        ev.event_type,
        ev.recommendation_version,
        ev.rank_position,
        ev.compatibility_score,
        dataSource,
        expiresAt,
      ]
    );
    if (ins.rowCount > 0) recorded++;
    else deduplicated++;
  }

  return { recorded, deduplicated, data_source: dataSource, schema_version: EVENT_SCHEMA_VERSION };
}

/**
 * Authoritative server-side outcome recorder called from swipes.js and safetyRoutes.js.
 * Fails soft (logs warning, never breaks core swipe/block/unmatch transactions).
 */
async function recordServerOutcome(query, {
  actorId,
  candidateId,
  eventType,
  recommendationVersion = RECOMMENDATION_VERSION,
  rankPosition = null,
  compatibilityScore = null,
  isDemo = false,
  eventKey = null,
  now = new Date(),
}) {
  if (!ALL_EVENT_TYPES.has(eventType) || !actorId || !candidateId || actorId === candidateId) return false;
  try {
    const actorRow = (
      await query("SELECT is_demo, privacy_settings FROM profiles WHERE id = $1", [actorId])
    ).rows[0];
    if (!actorRow) return false;
    if (!hasPersonalizationConsent(actorRow.privacy_settings)) return false;

    const dataSource = isDemo || actorRow.is_demo ? "demo" : "real";
    const safeVersion = typeof recommendationVersion === "string" && VALID_VERSION.test(recommendationVersion)
      ? recommendationVersion
      : RECOMMENDATION_VERSION;
    const safeRank = Number.isInteger(rankPosition) && rankPosition >= 0 && rankPosition <= 500 ? rankPosition : null;
    const safeScore = Number.isInteger(compatibilityScore) && compatibilityScore >= 0 && compatibilityScore <= 100
      ? compatibilityScore
      : null;

    // If no explicit key is supplied, use deterministic per-(type, candidate) key for idempotent outcomes
    const key = eventKey && VALID_KEY.test(eventKey)
      ? eventKey
      : `out:${eventType}:${candidateId}:${crypto.createHash("sha256").update(`${actorId}:${candidateId}:${eventType}`).digest("hex").slice(0, 12)}`;

    const res = await query(
      `INSERT INTO recommendation_events
        (schema_version, event_key, actor_id, candidate_id, event_type, recommendation_version, rank_position, compatibility_score, data_source, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (actor_id, event_key) DO NOTHING
       RETURNING id`,
      [
        EVENT_SCHEMA_VERSION,
        key,
        actorId,
        candidateId,
        eventType,
        safeVersion,
        safeRank,
        safeScore,
        dataSource,
        computeExpiresAt(now),
      ]
    );
    return res.rowCount > 0;
  } catch (err) {
    logger.warn("recommendation outcome recording skipped", { eventType, err: err?.message });
    return false;
  }
}

/** Purges expired recommendation events per configured retention window. */
async function purgeExpiredRecommendationEvents(now = new Date()) {
  const res = await db.query("DELETE FROM recommendation_events WHERE expires_at <= $1", [now]);
  return res.rowCount || 0;
}

module.exports = {
  EVENT_SCHEMA_VERSION,
  ALL_EVENT_TYPES,
  ALLOWED_DATA_SOURCES,
  MAX_BATCH_SIZE,
  getRetentionDays,
  computeExpiresAt,
  hasPersonalizationConsent,
  validateClientEventBatch,
  recordClientImpressions,
  recordServerOutcome,
  purgeExpiredRecommendationEvents,
};
