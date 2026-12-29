// UPG-07: Explainable, metadata-only behavior risk engine.
//
// Core principles:
//  - Uses ONLY permitted operational metadata (never reads unshared E2EE private chat contents).
//  - Metadata signals are ADVISORY ONLY — never proof of malicious intent and never trigger autonomous bans.
//  - Every elevated/high score includes explicit, human-readable reasons.
//  - Configurable thresholds and automatic signal expiration (TTL).
//  - Resistant to single-reporter report abuse: repeated-report escalation requires multiple DISTINCT reporters.

const db = require("../db");
const logger = require("../logger");

function envInt(name, fallback, min = 1, max = 100000) {
  const n = parseInt(process.env[name], 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function getRiskConfig() {
  return {
    swipeHourlyThreshold: envInt("RISK_SWIPE_HOURLY_THRESHOLD", 120, 10, 5000),
    distinctReportsThreshold: envInt("RISK_DISTINCT_REPORTERS_THRESHOLD", 2, 2, 50),
    rateLimitViolationsThreshold: envInt("RISK_RATE_LIMIT_THRESHOLD", 5, 2, 200),
    signalTtlHours: {
      swipe_rate_high: envInt("RISK_TTL_SWIPE_HOURS", 72, 1, 720),
      repeated_reports: envInt("RISK_TTL_REPORT_HOURS", 720, 24, 4320),
      excessive_registrations: envInt("RISK_TTL_REG_HOURS", 168, 1, 720),
      rate_limit_violations: envInt("RISK_TTL_RATE_HOURS", 72, 1, 720),
      unusual_invite_or_notify: envInt("RISK_TTL_INVITE_HOURS", 168, 1, 720),
      suspicious_public_content: envInt("RISK_TTL_CONTENT_HOURS", 336, 1, 720),
    },
    weights: {
      swipe_rate_high: 20,
      repeated_reports: 35,
      excessive_registrations: 25,
      rate_limit_violations: 15,
      unusual_invite_or_notify: 20,
      suspicious_public_content: 25,
    },
    // Per-signal-type cap prevents any single noisy signal (e.g., high activity alone)
    // from falsely classifying a legitimate active member as high-risk without corroboration.
    perTypeCap: {
      swipe_rate_high: 30,
      repeated_reports: 70,
      excessive_registrations: 40,
      rate_limit_violations: 30,
      unusual_invite_or_notify: 30,
      suspicious_public_content: 50,
    },
  };
}

/**
 * Pure, independently testable risk evaluator.
 * Takes active (non-expired) signal records and returns an explainable score, level, and reasons.
 */
function evaluateRiskSignals(signals = [], config = getRiskConfig()) {
  const now = Date.now();
  const active = (Array.isArray(signals) ? signals : []).filter((s) => {
    if (!s || !s.signal_type) return false;
    if (s.expires_at && new Date(s.expires_at).getTime() <= now) return false;
    return true;
  });

  const totalsByType = new Map();
  const reasonsByType = new Map();

  for (const s of active) {
    const type = s.signal_type;
    const w = Math.max(0, Number(s.weight) || config.weights[type] || 10);
    const cap = config.perTypeCap[type] ?? 50;
    const next = Math.min(cap, (totalsByType.get(type) || 0) + w);
    totalsByType.set(type, next);

    if (!reasonsByType.has(type)) {
      reasonsByType.set(type, {
        signal_type: type,
        count: 0,
        capped_weight: 0,
        latest_reason: s.reason || type,
      });
    }
    const entry = reasonsByType.get(type);
    entry.count += 1;
    entry.capped_weight = next;
    if (s.reason) entry.latest_reason = s.reason;
  }

  let rawScore = 0;
  for (const v of totalsByType.values()) rawScore += v;
  const score = Math.min(100, rawScore);
  const level = score >= 60 ? "high" : score >= 30 ? "elevated" : "low";

  const reasons = [...reasonsByType.values()]
    .sort((a, b) => b.capped_weight - a.capped_weight)
    .map((r) => `${r.latest_reason} (${r.count}×, weight ${r.capped_weight})`);

  return {
    score,
    level,
    signal_count: active.length,
    signal_types: [...totalsByType.keys()],
    reasons,
    advisory_only: true,
    notice: "Behavioral risk signals are advisory indicators for human review, not proof of malicious intent.",
  };
}

async function recordRiskSignal(query, { userId, signalType, reason, metadata = {}, weight = null, ttlHours = null }) {
  if (!userId || !signalType) return null;
  const cfg = getRiskConfig();
  const w = Math.min(100, Math.max(1, Number(weight) || cfg.weights[signalType] || 15));
  const hours = ttlHours ?? cfg.signalTtlHours[signalType] ?? 168;
  try {
    const res = await query(
      `INSERT INTO safety_risk_signals (user_id, signal_type, weight, reason, metadata, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, NOW() + ($6 || ' hours')::interval)
       RETURNING id, signal_type, weight, reason, created_at, expires_at`,
      [userId, signalType, w, String(reason || signalType).slice(0, 300), JSON.stringify(metadata || {}), String(hours)]
    );
    return res.rows[0] ?? null;
  } catch (err) {
    logger.warn("recordRiskSignal failed", { signalType, message: err?.message });
    return null;
  }
}

/**
 * Checks whether a member exceeded the hourly swipe burst threshold and records at most
 * one swipe_rate_high signal per 6-hour window (to avoid flooding signals for legitimate active users).
 */
async function maybeRecordSwipeBurst(query, userId) {
  const cfg = getRiskConfig();
  const recent = (
    await query(
      `SELECT COUNT(*)::int AS n FROM swipes
       WHERE swiper_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
      [userId]
    )
  ).rows[0]?.n ?? 0;

  if (recent < cfg.swipeHourlyThreshold) return null;

  const existing = await query(
    `SELECT 1 FROM safety_risk_signals
     WHERE user_id = $1 AND signal_type = 'swipe_rate_high' AND created_at > NOW() - INTERVAL '6 hours'
     LIMIT 1`,
    [userId]
  );
  if (existing.rowCount > 0) return null;

  return recordRiskSignal(query, {
    userId,
    signalType: "swipe_rate_high",
    reason: `High swipe rate (${recent} swipes in 1 hour; threshold ${cfg.swipeHourlyThreshold})`,
    metadata: { hourly_swipes: recent, threshold: cfg.swipeHourlyThreshold },
  });
}

/**
 * Evaluates distinct-reporter abuse reports against `reportedId` in the last 30 days.
 * Requiring distinct reporters prevents a single malicious user from inflating someone's risk score.
 */
async function maybeRecordRepeatedReports(query, reportedId, { isDemo = false } = {}) {
  if (isDemo) return null;
  const cfg = getRiskConfig();
  const distinctCount = (
    await query(
      `SELECT COUNT(DISTINCT reporter_id)::int AS n FROM user_reports
       WHERE reported_id = $1 AND is_demo = false AND created_at > NOW() - INTERVAL '30 days'`,
      [reportedId]
    )
  ).rows[0]?.n ?? 0;

  if (distinctCount < cfg.distinctReportsThreshold) return null;

  const existing = await query(
    `SELECT 1 FROM safety_risk_signals
     WHERE user_id = $1 AND signal_type = 'repeated_reports' AND created_at > NOW() - INTERVAL '24 hours'
     LIMIT 1`,
    [reportedId]
  );
  if (existing.rowCount > 0) return null;

  return recordRiskSignal(query, {
    userId: reportedId,
    signalType: "repeated_reports",
    reason: `Reported by ${distinctCount} distinct members within 30 days`,
    metadata: { distinct_reporters_30d: distinctCount },
  });
}

async function computeAccountRisk(userId, query = db.query) {
  const { rows } = await query(
    `SELECT signal_type, weight, reason, created_at, expires_at
     FROM safety_risk_signals
     WHERE user_id = $1 AND expires_at > NOW()
     ORDER BY created_at DESC
     LIMIT 100`,
    [userId]
  );
  return evaluateRiskSignals(rows);
}

async function cleanupExpiredRiskSignals(query = db.query) {
  const res = await query("DELETE FROM safety_risk_signals WHERE expires_at <= NOW()");
  return { deleted: res.rowCount };
}

module.exports = {
  getRiskConfig,
  evaluateRiskSignals,
  recordRiskSignal,
  maybeRecordSwipeBurst,
  maybeRecordRepeatedReports,
  computeAccountRisk,
  cleanupExpiredRiskSignals,
};
