// UPG-06: Privacy-safe aggregate AI observability and per-user usage quotas.
// NEVER logs or stores private message content, prompts, bios, or generated outputs.

const db = require("../db");
const logger = require("../logger");
const { getQuotas } = require("./config");
const metrics = require("../infra/metrics");

async function recordUsage({
  userId = null,
  capability,
  provider,
  mode,
  status,
  latencyMs = 0,
  inputChars = 0,
  outputChars = 0,
  estimatedCostUsd = 0,
}) {
  metrics.recordAiRequest(capability, status, latencyMs);
  try {
    await db.query(
      `INSERT INTO ai_usage_events
         (user_id, capability, provider, mode, status, latency_ms, input_chars, output_chars, estimated_cost_usd)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        userId,
        capability,
        String(provider || "unknown").slice(0, 64),
        mode,
        status,
        Math.max(0, Math.round(Number(latencyMs) || 0)),
        Math.max(0, Math.round(Number(inputChars) || 0)),
        Math.max(0, Math.round(Number(outputChars) || 0)),
        Math.max(0, Number(estimatedCostUsd) || 0),
      ]
    );
  } catch (err) {
    // Telemetry failures must never break user-facing messaging or AI flows.
    logger.warn("ai usage event recording failed", { capability, status, message: err?.message });
  }
}

async function checkUserQuota(userId, capability) {
  const quotas = getQuotas();
  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS hourly_total,
       COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 day')::int AS daily_total,
       COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour' AND capability = 'conversation_starters')::int AS starters_hourly
     FROM ai_usage_events
     WHERE user_id = $1 AND status IN ('ok', 'blocked_injection', 'timeout', 'error')`,
    [userId]
  );
  const usage = rows[0] || { hourly_total: 0, daily_total: 0, starters_hourly: 0 };

  if (capability === "conversation_starters" && usage.starters_hourly >= quotas.startersHourly) {
    return {
      allowed: false,
      code: "starter_quota_exceeded",
      error: "You have reached the hourly conversation starter limit. Please try again later.",
      usage,
      quotas,
    };
  }
  if (usage.hourly_total >= quotas.hourly) {
    return {
      allowed: false,
      code: "ai_hourly_quota_exceeded",
      error: "Hourly AI assistant limit reached. Please try again shortly.",
      usage,
      quotas,
    };
  }
  if (usage.daily_total >= quotas.daily) {
    return {
      allowed: false,
      code: "ai_daily_quota_exceeded",
      error: "Daily AI assistant limit reached. Your limit resets over the next 24 hours.",
      usage,
      quotas,
    };
  }

  return {
    allowed: true,
    remaining: {
      hourly: Math.max(0, quotas.hourly - usage.hourly_total),
      daily: Math.max(0, quotas.daily - usage.daily_total),
      startersHourly: Math.max(0, quotas.startersHourly - usage.starters_hourly),
    },
    usage,
    quotas,
  };
}

async function getAggregateMetrics(hours = 24) {
  const windowHours = Math.min(Math.max(parseInt(hours, 10) || 24, 1), 720);
  const { rows } = await db.query(
    `SELECT
       capability,
       provider,
       mode,
       COUNT(*)::int AS total_requests,
       COUNT(*) FILTER (WHERE status = 'ok')::int AS ok_requests,
       COUNT(*) FILTER (WHERE status = 'blocked_injection')::int AS blocked_injections,
       COUNT(*) FILTER (WHERE status IN ('timeout', 'error'))::int AS failed_requests,
       COUNT(*) FILTER (WHERE status = 'quota_exceeded')::int AS quota_rejections,
       ROUND(AVG(latency_ms))::int AS avg_latency_ms,
       COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0)::int AS p95_latency_ms,
       COALESCE(SUM(estimated_cost_usd), 0)::float AS total_cost_usd
     FROM ai_usage_events
     WHERE created_at > NOW() - ($1 || ' hours')::interval
     GROUP BY capability, provider, mode
     ORDER BY total_requests DESC`,
    [String(windowHours)]
  );
  return { window_hours: windowHours, metrics: rows };
}

module.exports = {
  recordUsage,
  checkUserQuota,
  getAggregateMetrics,
};
