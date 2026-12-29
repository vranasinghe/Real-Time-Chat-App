// Model governance, versioned registry, approval-gated promotion, deterministic rollback,
// and distribution/quality drift detection for Dateza recommendations (UPG-03 §7).

const db = require("./db");
const { RECOMMENDATION_VERSION } = require("./recommendations");

const VALID_FAMILIES = new Set([
  "heuristic",
  "weight_tuned",
  "logistic_regression",
  "ltr_pairwise",
  "collaborative_filtering",
]);

const DEFAULT_DRIFT_THRESHOLDS = Object.freeze({
  maxMutualMatchRelativeDrop: 0.20,  // >20% relative drop in mutual match rate
  maxSafetyNegativeIncrease: 0.02,   // >2 percentage points increase in block/unmatch rate
  maxExposureGini: 0.70,             // excessive concentration on few profiles
  maxScoreMeanShift: 12,             // >12 pt shift on 0..100 compatibility scale
  maxLatencyP95Ms: 150,              // p95 latency regression ceiling
});

/**
 * Pure drift evaluation comparing a current window snapshot against a baseline snapshot.
 * Returns { drift_detected, reasons }.
 */
function detectDrift(baselineMetrics, currentMetrics, thresholds = DEFAULT_DRIFT_THRESHOLDS) {
  const reasons = [];
  if (!currentMetrics || typeof currentMetrics !== "object") {
    return { drift_detected: false, reasons };
  }

  if (typeof currentMetrics.safety_violation_rate === "number" && currentMetrics.safety_violation_rate > 0) {
    reasons.push(`Hard safety constraint violation rate is non-zero (${currentMetrics.safety_violation_rate}).`);
  }

  if (
    typeof baselineMetrics?.mutual_match_rate === "number" &&
    baselineMetrics.mutual_match_rate > 0 &&
    typeof currentMetrics.mutual_match_rate === "number"
  ) {
    const relDrop = (baselineMetrics.mutual_match_rate - currentMetrics.mutual_match_rate) / baselineMetrics.mutual_match_rate;
    if (relDrop > thresholds.maxMutualMatchRelativeDrop) {
      reasons.push(`Mutual match rate dropped by ${(relDrop * 100).toFixed(1)}% relative to baseline.`);
    }
  }

  if (
    typeof baselineMetrics?.safety_negative_rate === "number" &&
    typeof currentMetrics.safety_negative_rate === "number"
  ) {
    const inc = currentMetrics.safety_negative_rate - baselineMetrics.safety_negative_rate;
    if (inc > thresholds.maxSafetyNegativeIncrease) {
      reasons.push(`Block/unmatch negative rate increased by +${(inc * 100).toFixed(1)} pts.`);
    }
  }

  if (typeof currentMetrics.exposure_gini === "number" && currentMetrics.exposure_gini > thresholds.maxExposureGini) {
    reasons.push(`Exposure concentration Gini (${currentMetrics.exposure_gini.toFixed(3)}) exceeds ${thresholds.maxExposureGini}.`);
  }

  if (
    typeof baselineMetrics?.score_mean === "number" &&
    typeof currentMetrics.score_mean === "number" &&
    Math.abs(currentMetrics.score_mean - baselineMetrics.score_mean) > thresholds.maxScoreMeanShift
  ) {
    reasons.push(`Mean compatibility score shifted by ${Math.abs(currentMetrics.score_mean - baselineMetrics.score_mean).toFixed(1)} pts.`);
  }

  if (typeof currentMetrics.latency_p95_ms === "number" && currentMetrics.latency_p95_ms > thresholds.maxLatencyP95Ms) {
    reasons.push(`p95 recommendation latency (${currentMetrics.latency_p95_ms.toFixed(1)} ms) exceeds ${thresholds.maxLatencyP95Ms} ms.`);
  }

  return { drift_detected: reasons.length > 0, reasons };
}

/** Pure promotion eligibility validator enforcing governance gates before production activation. */
function validatePromotionCandidate(modelRow, { approver }) {
  if (!modelRow) return { ok: false, reason: "Model version not found." };
  if (!approver || typeof approver !== "string" || !approver.trim()) {
    return { ok: false, reason: "Explicit approver identity is required before model promotion." };
  }
  const meta = modelRow.evaluation_metadata && typeof modelRow.evaluation_metadata === "object"
    ? modelRow.evaluation_metadata
    : {};

  if (typeof meta.safety_violation_rate !== "number" || meta.safety_violation_rate !== 0) {
    return { ok: false, reason: "Cannot promote model without verified safety_violation_rate === 0." };
  }

  if (modelRow.model_family !== "heuristic" && meta.real_world_verified !== true) {
    return {
      ok: false,
      reason: "Learned personalization models cannot be promoted using synthetic evaluation alone; real-world temporal verification is required.",
    };
  }

  if (!modelRow.fallback_version) {
    return { ok: false, reason: "Model must declare a deterministic fallback_version." };
  }

  return { ok: true };
}

async function registerCandidateModel({
  version,
  modelFamily,
  parameters,
  evaluationMetadata,
  fallbackVersion = RECOMMENDATION_VERSION,
}) {
  if (!version || typeof version !== "string" || version.length > 64) {
    throw new Error("Invalid model version.");
  }
  if (!VALID_FAMILIES.has(modelFamily)) {
    throw new Error(`Invalid model family: ${modelFamily}`);
  }
  const res = await db.query(
    `INSERT INTO recommendation_models (version, model_family, status, fallback_version, parameters, evaluation_metadata)
     VALUES ($1, $2, 'candidate', $3, $4::jsonb, $5::jsonb)
     ON CONFLICT (version) DO UPDATE SET
       parameters = EXCLUDED.parameters,
       evaluation_metadata = EXCLUDED.evaluation_metadata
     RETURNING *`,
    [version, modelFamily, fallbackVersion, JSON.stringify(parameters), JSON.stringify(evaluationMetadata || {})]
  );
  return res.rows[0];
}

async function promoteModel(version, { approver }) {
  return db.withTransaction(async (q) => {
    const found = (await q("SELECT * FROM recommendation_models WHERE version = $1 FOR UPDATE", [version])).rows[0];
    const check = validatePromotionCandidate(found, { approver });
    if (!check.ok) {
      const err = new Error(check.reason);
      err.code = "promotion_blocked";
      throw err;
    }

    await q("UPDATE recommendation_models SET status = 'archived' WHERE status = 'active' AND version != $1", [version]);
    const updated = (
      await q(
        `UPDATE recommendation_models
         SET status = 'active', approved_by = $2, approved_at = NOW(), promoted_at = NOW()
         WHERE version = $1
         RETURNING *`,
        [version, approver.trim()]
      )
    ).rows[0];
    return updated;
  });
}

async function rollbackActiveModel({ targetVersion = RECOMMENDATION_VERSION } = {}) {
  return db.withTransaction(async (q) => {
    const fallback = (await q("SELECT * FROM recommendation_models WHERE version = $1 FOR UPDATE", [targetVersion])).rows[0];
    if (!fallback) {
      const err = new Error(`Fallback model "${targetVersion}" does not exist.`);
      err.code = "fallback_missing";
      throw err;
    }
    await q(
      "UPDATE recommendation_models SET status = 'rolled_back', rolled_back_at = NOW() WHERE status = 'active' AND version != $1",
      [targetVersion]
    );
    const restored = (
      await q("UPDATE recommendation_models SET status = 'active', promoted_at = NOW() WHERE version = $1 RETURNING *", [targetVersion])
    ).rows[0];
    return restored;
  });
}

async function getActiveModel() {
  try {
    const res = await db.query("SELECT * FROM recommendation_models WHERE status = 'active' ORDER BY promoted_at DESC LIMIT 1");
    return res.rows[0] ?? null;
  } catch {
    return null; // Deterministic fallback to in-code content-v1 if DB registry unavailable
  }
}

async function recordDriftSnapshot({ modelVersion, dataSource, windowStart, windowEnd, baselineMetrics, currentMetrics }) {
  const { drift_detected, reasons } = detectDrift(baselineMetrics, currentMetrics);
  const res = await db.query(
    `INSERT INTO recommendation_drift_snapshots
      (model_version, data_source, window_start, window_end, metrics, drift_detected, drift_reasons)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb)
     RETURNING *`,
    [
      modelVersion,
      dataSource,
      windowStart,
      windowEnd,
      JSON.stringify(currentMetrics),
      drift_detected,
      JSON.stringify(reasons),
    ]
  );
  return res.rows[0];
}

module.exports = {
  VALID_FAMILIES,
  DEFAULT_DRIFT_THRESHOLDS,
  detectDrift,
  validatePromotionCandidate,
  registerCandidateModel,
  promoteModel,
  rollbackActiveModel,
  getActiveModel,
  recordDriftSnapshot,
};
