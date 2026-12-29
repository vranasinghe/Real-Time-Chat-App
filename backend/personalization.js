// Responsible behavior-based personalization & activation gates (UPG-03 §5 & §6).
//
// Core safeguards:
//   - Strict real-data sufficiency & density gates BEFORE activating any learned model.
//   - Collaborative filtering is explicitly blocked when interaction density < 0.005 or
//     user/interaction counts are below threshold.
//   - Multi-objective optimization includes NDCG, mutual match quality, exposure balance,
//     and safety negative penalties — NEVER optimizes solely for swipes/engagement.
//   - Zero deep learning; zero private chat content; deterministic fallback to `content-v1`.

const rec = require("./recommendations");
const evalMod = require("./recommendationEval");

const MIN_DATA_THRESHOLDS = Object.freeze({
  weight_tuned: {
    minRealUsers: 200,
    minRealInteractions: 1000,
    minMutualMatches: 50,
    minDensity: 0,
  },
  logistic_regression: {
    minRealUsers: 200,
    minRealInteractions: 1000,
    minMutualMatches: 50,
    minDensity: 0,
  },
  ltr_pairwise: {
    minRealUsers: 500,
    minRealInteractions: 5000,
    minMutualMatches: 200,
    minDensity: 0,
  },
  collaborative_filtering: {
    minRealUsers: 1000,
    minRealInteractions: 10000,
    minMutualMatches: 400,
    minDensity: 0.005, // >= 0.5% observed pair density required before CF activation
  },
});

const EMBEDDING_POLICY = Object.freeze({
  active: false,
  reason: "Structured profile attributes cover current signals; no real labeled interaction dataset demonstrates material lift over content-v1, and candidate pools (<=250) do not justify vector-search infrastructure.",
  approved_future_candidates: ["intfloat/multilingual-e5-small"],
  allowed_input_fields: ["bio", "interests"],
  prohibited_input_fields: ["messages", "swipe_message", "email", "birthdate", "private_photos"],
  prefer_local_inference: true,
  vector_search_min_catalog: 25000,
});

/** Computes interaction dataset statistics and checks activation eligibility for a model family. */
function checkPersonalizationEligibility({ modelFamily, dataSource, events = [] }) {
  const reqs = MIN_DATA_THRESHOLDS[modelFamily];
  if (!reqs) {
    return { eligible: false, reasons: [`Unknown personalization model family: ${modelFamily}`], stats: null };
  }

  const realEvents = events.filter((e) => (e.data_source || dataSource) === "real");
  const actors = new Set();
  const candidates = new Set();
  const pairs = new Set();
  let mutualMatches = 0;

  for (const ev of realEvents) {
    if (ev.event_type === "impression") continue;
    actors.add(ev.actor_id);
    candidates.add(ev.candidate_id);
    pairs.add(`${ev.actor_id}|${ev.candidate_id}`);
    if (ev.event_type === "mutual_match") mutualMatches++;
  }

  const possiblePairs = actors.size * candidates.size;
  const density = possiblePairs > 0 ? pairs.size / possiblePairs : 0;

  const stats = {
    data_source: dataSource,
    real_users: actors.size,
    real_interactions: pairs.size,
    real_mutual_matches: mutualMatches,
    interaction_density: Math.round(density * 100000) / 100000,
  };

  const reasons = [];
  if (dataSource !== "real") {
    reasons.push(`Data source is "${dataSource}"; learned personalization may only activate on authorized real user data.`);
  }
  if (stats.real_users < reqs.minRealUsers) {
    reasons.push(`Insufficient real users (${stats.real_users} < ${reqs.minRealUsers}).`);
  }
  if (stats.real_interactions < reqs.minRealInteractions) {
    reasons.push(`Insufficient real interactions (${stats.real_interactions} < ${reqs.minRealInteractions}).`);
  }
  if (stats.real_mutual_matches < reqs.minMutualMatches) {
    reasons.push(`Insufficient real mutual matches (${stats.real_mutual_matches} < ${reqs.minMutualMatches}).`);
  }
  if (reqs.minDensity > 0 && stats.interaction_density < reqs.minDensity) {
    reasons.push(`Insufficient interaction matrix density (${stats.interaction_density} < ${reqs.minDensity}) for ${modelFamily}.`);
  }

  return {
    eligible: reasons.length === 0,
    fallback_version: rec.RECOMMENDATION_VERSION,
    reasons,
    stats,
  };
}

// ---- Multi-Objective Utility (Safety + Mutual Match + NDCG - Exposure Concentration) -----------

function multiObjectiveScore(metrics) {
  if (!metrics || metrics.safety_violation_count > 0) return -Infinity;
  return (
    0.50 * metrics.ndcg_at_k +
    0.35 * metrics.mutual_match_rate -
    0.10 * metrics.exposure_gini -
    1.00 * metrics.safety_negative_rate
  );
}

// ---- Method 1: Constrained Preference-Weight Adjustment ----------------------------------------

/**
 * Evaluates a bounded simplex of interpretable heuristic weights on a training/validation split
 * optimizing multi-objective utility (NDCG + mutual match quality - exposure Gini - safety negatives).
 */
function fitConstrainedWeights({ profiles, trainEvents, valEvents, safetyContext = {}, k = 5, now = new Date(), dataSource = "synthetic" }) {
  const candidates = [
    { interests: 0.40, relationship_intention: 0.20, languages: 0.15, preference_alignment: 0.25 },
    { interests: 0.35, relationship_intention: 0.25, languages: 0.15, preference_alignment: 0.25 },
    { interests: 0.30, relationship_intention: 0.25, languages: 0.15, preference_alignment: 0.30 },
    { interests: 0.45, relationship_intention: 0.20, languages: 0.10, preference_alignment: 0.25 },
    { interests: 0.30, relationship_intention: 0.30, languages: 0.15, preference_alignment: 0.25 },
    { interests: 0.35, relationship_intention: 0.20, languages: 0.20, preference_alignment: 0.25 },
  ];

  // Combine train + val strictly for weight selection (test split is NEVER touched here)
  const fitEvents = [...trainEvents, ...valEvents];
  let best = null;

  for (const weights of candidates) {
    const metrics = evalMod.evaluateModel({
      modelName: "weight-tuned-candidate",
      rankFn: (viewer, eligible, opts) => evalMod.rankReciprocal(viewer, eligible, { ...opts, weights, includeDiversity: false }),
      profiles,
      evalEvents: fitEvents,
      safetyContext,
      k,
      now,
      dataSource,
    });
    const utility = multiObjectiveScore(metrics);
    if (!best || utility > best.utility) {
      best = { weights, utility: Math.round(utility * 10000) / 10000, fitMetrics: metrics };
    }
  }

  return {
    version: "weight-tuned-v1",
    model_family: "weight_tuned",
    weights: best.weights,
    utility: best.utility,
    fit_metrics: best.fitMetrics,
  };
}

// ---- Method 2: L2-Regularized Logistic Regression on Interpretable Reciprocal Features ---------

function extractPairFeatures(viewer, candidate) {
  const vInt = rec.normalizeInterests(viewer?.interests).set;
  const cInt = rec.normalizeInterests(candidate?.interests).set;
  const interestJaccard = rec.jaccardSimilarity(vInt, cInt) ?? 0.5;
  const intention = rec.intentionAlignment(viewer?.relationship_intention, candidate?.relationship_intention) ?? 0.5;
  const lang = rec.languageCompatibility(rec.normalizeLanguages(viewer?.languages), rec.normalizeLanguages(candidate?.languages))?.score ?? 0.5;
  const prefAB = rec.directionalPreferenceAlignment(viewer, candidate) ?? 0.5;
  const prefBA = rec.directionalPreferenceAlignment(candidate, viewer) ?? 0.5;
  const recipPref = Math.sqrt(Math.max(0, prefAB) * Math.max(0, prefBA));
  return [interestJaccard, intention, lang, recipPref];
}

function sigmoid(z) {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

/**
 * Trains a tiny, interpretable L2-regularized logistic regression scorer strictly on the train split.
 * Positive label: mutual_match (weight 2.0) or like/super (weight 1.0).
 * Negative label: pass (weight 1.0) or block/unmatch (weight 3.0 safety penalty).
 */
function trainLogisticScorer({ profiles, trainEvents, epochs = 120, lr = 0.25, l2 = 0.02 }) {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const relMap = evalMod.buildRelevanceMap(trainEvents);

  const samples = [];
  for (const [key, rel] of relMap.entries()) {
    const [actorId, candId] = key.split("|");
    const v = byId.get(actorId);
    const c = byId.get(candId);
    if (!v || !c) continue;
    const x = extractPairFeatures(v, c);
    const y = rel.grade >= 1 ? 1 : 0;
    const sampleWeight = rel.safetyNegative ? 3.0 : rel.mutual ? 2.0 : 1.0;
    samples.push({ x, y, w: sampleWeight });
  }

  const weights = [0.40, 0.20, 0.15, 0.25];
  let bias = -0.5;

  if (samples.length > 0) {
    const totalW = samples.reduce((s, item) => s + item.w, 0);
    for (let ep = 0; ep < epochs; ep++) {
      const gradW = [0, 0, 0, 0];
      let gradB = 0;
      for (const s of samples) {
        const z = bias + weights[0] * s.x[0] + weights[1] * s.x[1] + weights[2] * s.x[2] + weights[3] * s.x[3];
        const err = (sigmoid(z) - s.y) * s.w;
        gradB += err;
        for (let j = 0; j < 4; j++) gradW[j] += err * s.x[j];
      }
      bias -= lr * (gradB / totalW);
      for (let j = 0; j < 4; j++) {
        weights[j] -= lr * (gradW[j] / totalW + l2 * weights[j]);
        // Keep feature weights non-negative so higher alignment never reduces score
        if (weights[j] < 0) weights[j] = 0;
      }
    }
  }

  return {
    version: "logreg-v1",
    model_family: "logistic_regression",
    feature_names: ["interest_jaccard", "intention_alignment", "language_compatibility", "reciprocal_preference"],
    weights: weights.map((v) => Math.round(v * 10000) / 10000),
    bias: Math.round(bias * 10000) / 10000,
    train_samples: samples.length,
  };
}

function rankWithLogistic(model, viewer, eligibleCandidates) {
  return eligibleCandidates
    .map((c) => {
      const x = extractPairFeatures(viewer, c);
      const z = model.bias + model.weights[0] * x[0] + model.weights[1] * x[1] + model.weights[2] * x[2] + model.weights[3] * x[3];
      const prob = sigmoid(z);
      const score = Math.max(0, Math.min(100, Math.round(prob * 100)));
      return {
        ...c,
        rank_score: Math.round(prob * 1_000_000) / 1_000_000,
        compatibility_score: score,
        recommendation_version: model.version,
      };
    })
    .sort(rec.compareRanked);
}

module.exports = {
  MIN_DATA_THRESHOLDS,
  EMBEDDING_POLICY,
  checkPersonalizationEligibility,
  multiObjectiveScore,
  fitConstrainedWeights,
  extractPairFeatures,
  trainLogisticScorer,
  rankWithLogistic,
};
