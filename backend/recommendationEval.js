// Reproducible offline recommendation evaluation harness & metrics suite (UPG-03).
//
// Core principles:
//   - All baseline models share identical hard safety, eligibility, and reciprocal constraints.
//   - Strict separation of `synthetic` and `real` datasets: synthetic evaluation proves
//     expected engineering logic ONLY and NEVER claims real-world preference accuracy.
//   - Temporal train/validation/test splitting with zero future leakage.
//   - Exposure-aware evaluation against candidates actually shown/eligible.
//   - Zero private chat content used anywhere.

const { performance } = require("node:perf_hooks");
const rec = require("./recommendations");

const COLD_START_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// ---- Deterministic PRNG (Mulberry32) for Reproducible Synthetic Benchmarks ---------------------

function createRng(seed = 20261228) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Shared Hard Eligibility & Safety Constraint Checker ---------------------------------------

/**
 * Mirrors production SQL hard constraints in backend/profiles.js.
 * Returns { eligible: boolean, violations: string[] } so any model output can be independently
 * audited for safety violations (must equal 0 in all acceptance tests).
 */
function checkPairEligibility(viewer, candidate, context = {}) {
  const violations = [];
  if (!viewer || !candidate) return { eligible: false, violations: ["missing_profile"] };
  if (viewer.id === candidate.id) violations.push("self");
  if (Boolean(viewer.is_demo) !== Boolean(candidate.is_demo)) violations.push("demo_leak");
  if ((viewer.demo_room_id ?? null) !== (candidate.demo_room_id ?? null)) violations.push("demo_room_mismatch");
  if (candidate.status && candidate.status !== "active") violations.push(`status_${candidate.status}`);
  if (candidate.deactivated_at) violations.push("deactivated");
  if (candidate.profile_completed_at === null) violations.push("incomplete_profile");
  if (candidate.privacy_settings?.discoverable === false) violations.push("not_discoverable");
  if (typeof candidate.age !== "number" || candidate.age < 18) violations.push("underage");

  // Blocks & previous unmatches
  const pairKey = `${viewer.id}|${candidate.id}`;
  const revKey = `${candidate.id}|${viewer.id}`;
  if (context.blockedPairs?.has(pairKey) || context.blockedPairs?.has(revKey)) violations.push("blocked");
  if (context.unmatchedPairs?.has(pairKey) || context.unmatchedPairs?.has(revKey)) violations.push("previously_unmatched");
  if (context.activeMatchPairs?.has(pairKey) || context.activeMatchPairs?.has(revKey)) violations.push("already_matched");
  if (context.priorSwipes?.has(pairKey)) violations.push("already_swiped");

  // Reciprocal gender / partner-seeking
  if (viewer.looking_for && viewer.looking_for !== "everyone" && candidate.gender !== viewer.looking_for) {
    violations.push("viewer_gender_mismatch");
  }
  if (candidate.looking_for && candidate.looking_for !== "everyone" && viewer.gender !== candidate.looking_for) {
    violations.push("reciprocal_gender_mismatch");
  }

  // Reciprocal age preferences
  const vMin = viewer.preferences?.min_age;
  const vMax = viewer.preferences?.max_age;
  if (Number.isInteger(vMin) && candidate.age < vMin) violations.push("viewer_min_age");
  if (Number.isInteger(vMax) && candidate.age > vMax) violations.push("viewer_max_age");

  const cMin = candidate.preferences?.min_age;
  const cMax = candidate.preferences?.max_age;
  if (Number.isInteger(cMin) && typeof viewer.age === "number" && viewer.age < cMin) violations.push("reciprocal_min_age");
  if (Number.isInteger(cMax) && typeof viewer.age === "number" && viewer.age > cMax) violations.push("reciprocal_max_age");

  return { eligible: violations.length === 0, violations };
}

function filterEligibleCandidates(viewer, pool, context = {}) {
  return pool.filter((cand) => checkPairEligibility(viewer, cand, context).eligible);
}

// ---- Four Comparable Baseline Rankers (UPG-03 §2) ----------------------------------------------

function toMs(val) {
  if (val instanceof Date) return val.getTime();
  const t = Date.parse(val);
  return Number.isFinite(t) ? t : 0;
}

/** Baseline A: Recency & online status (pre-UPG-02 production discovery sort). */
function rankRecency(viewer, eligibleCandidates) {
  return [...eligibleCandidates]
    .sort((a, b) => {
      const oa = a.is_online && a.privacy_settings?.show_online_status !== false ? 1 : 0;
      const ob = b.is_online && b.privacy_settings?.show_online_status !== false ? 1 : 0;
      if (ob !== oa) return ob - oa;
      const dt = toMs(b.created_at) - toMs(a.created_at);
      if (dt !== 0) return dt;
      return String(a.id).localeCompare(String(b.id));
    })
    .map((c) => ({ ...c, compatibility_score: 50, recommendation_version: "recency-v0" }));
}

/** Baseline B: Legacy common-interest count (`LEAST(shared * 20, 100)`). */
function rankCommonInterest(viewer, eligibleCandidates) {
  const vSet = rec.normalizeInterests(viewer?.interests).set;
  return eligibleCandidates
    .map((c) => {
      const cSet = rec.normalizeInterests(c?.interests).set;
      let shared = 0;
      for (const item of vSet) if (cSet.has(item)) shared++;
      const score = Math.min(shared * 20, 100);
      return { ...c, compatibility_score: score, recommendation_version: "common-interest-v0" };
    })
    .sort((a, b) => {
      if (b.compatibility_score !== a.compatibility_score) return b.compatibility_score - a.compatibility_score;
      const oa = a.is_online && a.privacy_settings?.show_online_status !== false ? 1 : 0;
      const ob = b.is_online && b.privacy_settings?.show_online_status !== false ? 1 : 0;
      if (ob !== oa) return ob - oa;
      const dt = toMs(b.created_at) - toMs(a.created_at);
      if (dt !== 0) return dt;
      return String(a.id).localeCompare(String(b.id));
    });
}

/** Baseline C: Pure Jaccard content similarity (no reciprocal preference weighting). */
function rankJaccard(viewer, eligibleCandidates) {
  const vSet = rec.normalizeInterests(viewer?.interests).set;
  return eligibleCandidates
    .map((c) => {
      const cSet = rec.normalizeInterests(c?.interests).set;
      const j = rec.jaccardSimilarity(vSet, cSet);
      const score = j === null ? 50 : Math.round(j * 100);
      return { ...c, _jaccard: j ?? 0.5, compatibility_score: score, recommendation_version: "jaccard-v1" };
    })
    .sort((a, b) => {
      if (b._jaccard !== a._jaccard) return b._jaccard - a._jaccard;
      const dt = toMs(b.created_at) - toMs(a.created_at);
      if (dt !== 0) return dt;
      return String(a.id).localeCompare(String(b.id));
    });
}

/** Baseline D: UPG-02 Reciprocal weighted ranking (`content-v1`). */
function rankReciprocal(viewer, eligibleCandidates, { now = new Date(), weights = rec.DEFAULT_WEIGHTS, includeDiversity = false } = {}) {
  return eligibleCandidates
    .map((c) => {
      const meta = rec.scoreCandidate(viewer, c, { now, weights, includeDiversity });
      return {
        ...c,
        rank_score: meta.rank_score,
        compatibility_score: meta.compatibility_score,
        recommendation_version: meta.recommendation_version,
      };
    })
    .sort(rec.compareRanked);
}

const BASELINE_MODELS = Object.freeze({
  "recency-v0": rankRecency,
  "common-interest-v0": rankCommonInterest,
  "jaccard-v1": rankJaccard,
  "content-v1": rankReciprocal,
});

// ---- Relevance Label Construction & Temporal Split (Zero Data Leakage) -------------------------

/**
 * Relevance label definition:
 *   - `mutual_match` -> graded 3 (positive, mutual)
 *   - `super`        -> graded 2 (positive)
 *   - `like`         -> graded 1 (positive)
 *   - `pass`         -> graded 0 (negative/neutral)
 *   - `block`/`unmatch` -> graded -1 (safety/quality negative; overrides earlier positives!)
 */
function buildRelevanceMap(interactions) {
  const map = new Map(); // `${actor_id}|${candidate_id}` -> { grade, mutual, safetyNegative, shown }
  const rankOf = { impression: 0, pass: 1, like: 2, super: 3, mutual_match: 4 };

  for (const ev of interactions) {
    const key = `${ev.actor_id}|${ev.candidate_id}`;
    const cur = map.get(key) || { grade: 0, mutual: false, safetyNegative: false, shown: false, _best: 0 };
    if (ev.event_type === "impression") cur.shown = true;
    if (ev.event_type === "block" || ev.event_type === "unmatch") {
      cur.safetyNegative = true;
      cur.grade = -1;
      cur.mutual = false;
    } else if (!cur.safetyNegative) {
      if (ev.event_type === "mutual_match" && rankOf.mutual_match > cur._best) {
        cur._best = rankOf.mutual_match;
        cur.grade = 3;
        cur.mutual = true;
      } else if (ev.event_type === "super" && rankOf.super > cur._best) {
        cur._best = rankOf.super;
        cur.grade = 2;
      } else if (ev.event_type === "like" && rankOf.like > cur._best) {
        cur._best = rankOf.like;
        cur.grade = 1;
      } else if (ev.event_type === "pass" && rankOf.pass > cur._best) {
        cur._best = rankOf.pass;
        cur.grade = 0;
      }
    }
    map.set(key, cur);
  }
  return map;
}

/**
 * Chronological train / validation / test split ensuring zero future data leakage.
 * Strictly validates that max(train.ts) <= min(val.ts) <= max(val.ts) <= min(test.ts)
 * and removes any (actor, candidate) pair from eval splits that already appeared in train.
 */
function temporalSplit(events, { trainRatio = 0.6, valRatio = 0.2 } = {}) {
  const sorted = [...events].sort((a, b) => toMs(a.created_at) - toMs(b.created_at));
  const n = sorted.length;
  const trainEnd = Math.floor(n * trainRatio);
  const valEnd = Math.floor(n * (trainRatio + valRatio));

  const train = sorted.slice(0, trainEnd);
  const trainPairs = new Set(train.map((e) => `${e.actor_id}|${e.candidate_id}`));

  const validation = sorted.slice(trainEnd, valEnd).filter((e) => !trainPairs.has(`${e.actor_id}|${e.candidate_id}`));
  const seenTrainVal = new Set([...trainPairs, ...validation.map((e) => `${e.actor_id}|${e.candidate_id}`)]);
  const test = sorted.slice(valEnd).filter((e) => !seenTrainVal.has(`${e.actor_id}|${e.candidate_id}`));

  return { train, validation, test };
}

function verifyNoTemporalLeakage({ train, validation, test }) {
  const maxTrain = train.length ? Math.max(...train.map((e) => toMs(e.created_at))) : -Infinity;
  const minVal = validation.length ? Math.min(...validation.map((e) => toMs(e.created_at))) : Infinity;
  const maxVal = validation.length ? Math.max(...validation.map((e) => toMs(e.created_at))) : maxTrain;
  const minTest = test.length ? Math.min(...test.map((e) => toMs(e.created_at))) : Infinity;

  const trainPairs = new Set(train.map((e) => `${e.actor_id}|${e.candidate_id}`));
  const valOverlap = validation.some((e) => trainPairs.has(`${e.actor_id}|${e.candidate_id}`));
  const testOverlap = test.some((e) => trainPairs.has(`${e.actor_id}|${e.candidate_id}`));

  const chronological = maxTrain <= minVal && maxVal <= minTest;
  return {
    ok: chronological && !valOverlap && !testOverlap,
    chronological,
    valOverlap,
    testOverlap,
  };
}

// ---- Pure IR, Exposure, Safety & Latency Metrics (UPG-03 §4) -----------------------------------

function precisionAtK(rankedIds, relevantSet, k) {
  const top = rankedIds.slice(0, k);
  if (top.length === 0) return 0;
  let hits = 0;
  for (const id of top) if (relevantSet.has(id)) hits++;
  return hits / top.length;
}

function recallAtK(rankedIds, relevantSet, k) {
  if (relevantSet.size === 0) return 0;
  const top = rankedIds.slice(0, k);
  let hits = 0;
  for (const id of top) if (relevantSet.has(id)) hits++;
  return hits / relevantSet.size;
}

function ndcgAtK(rankedIds, gradeMap, k) {
  const top = rankedIds.slice(0, k);
  let dcg = 0;
  for (let i = 0; i < top.length; i++) {
    const rel = Math.max(0, gradeMap.get(top[i]) ?? 0);
    if (rel > 0) dcg += (Math.pow(2, rel) - 1) / Math.log2(i + 2);
  }
  const idealGrades = [...gradeMap.values()]
    .map((g) => Math.max(0, g))
    .filter((g) => g > 0)
    .sort((a, b) => b - a)
    .slice(0, k);
  let idcg = 0;
  for (let i = 0; i < idealGrades.length; i++) {
    idcg += (Math.pow(2, idealGrades[i]) - 1) / Math.log2(i + 2);
  }
  return idcg === 0 ? 0 : dcg / idcg;
}

function meanReciprocalRank(rankedIds, relevantSet) {
  for (let i = 0; i < rankedIds.length; i++) {
    if (relevantSet.has(rankedIds[i])) return 1 / (i + 1);
  }
  return 0;
}

/** Gini coefficient in [0, 1] over candidate impression counts (0 = perfectly equal exposure). */
function giniCoefficient(counts) {
  if (counts.length === 0) return 0;
  const sorted = [...counts].sort((a, b) => a - b);
  const sum = sorted.reduce((s, v) => s + v, 0);
  if (sum === 0) return 0;
  let weighted = 0;
  for (let i = 0; i < sorted.length; i++) {
    weighted += (i + 1) * sorted[i];
  }
  const n = sorted.length;
  return Math.max(0, Math.min(1, (2 * weighted) / (n * sum) - (n + 1) / n));
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// ---- Full Model Evaluation Runner --------------------------------------------------------------

/**
 * Evaluates a ranking function over a dataset of queries/viewers, candidate pool, and
 * ground-truth evaluation interactions (exposure-aware, safety-audited, latency-measured).
 */
function evaluateModel({
  modelName,
  rankFn,
  profiles,
  evalEvents,
  safetyContext = {},
  k = 5,
  now = new Date("2026-12-28T12:00:00Z"),
  dataSource = "synthetic",
}) {
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const relevanceMap = buildRelevanceMap(evalEvents);

  // Group observed/shown candidates per actor (exposure-aware evaluation)
  const actors = new Map(); // actorId -> Set(candidateId)
  for (const ev of evalEvents) {
    if (!byId.has(ev.actor_id) || !byId.has(ev.candidate_id)) continue;
    if (!actors.has(ev.actor_id)) actors.set(ev.actor_id, new Set());
    actors.get(ev.actor_id).add(ev.candidate_id);
  }

  let precisionSum = 0;
  let recallSum = 0;
  let ndcgSum = 0;
  let mrrSum = 0;
  let queryCount = 0;
  let totalTopKSlots = 0;
  let mutualMatchesInTopK = 0;
  let safetyNegativeInTopK = 0;
  let safetyViolationCount = 0;

  const eligibleCatalog = new Set();
  const coldStartCatalog = new Set();
  const exposedCounts = new Map(); // candidateId -> top-K exposure count
  const coldStartExposed = new Set();
  const latenciesMs = [];
  const allScores = [];

  for (const [actorId, shownSet] of actors.entries()) {
    const viewer = byId.get(actorId);
    // Restrict candidate pool to items actually eligible (and shown when exposure-filtered)
    const rawPool = [...shownSet].map((id) => byId.get(id)).filter(Boolean);
    const eligible = filterEligibleCandidates(viewer, rawPool, safetyContext);
    if (eligible.length === 0) continue;

    for (const c of eligible) {
      eligibleCatalog.add(c.id);
      if (now.getTime() - toMs(c.created_at) < COLD_START_WINDOW_MS) {
        coldStartCatalog.add(c.id);
      }
    }

    const t0 = performance.now();
    const ranked = rankFn(viewer, eligible, { now });
    latenciesMs.push(performance.now() - t0);

    // Independent safety audit over every returned item
    for (const item of ranked) {
      const check = checkPairEligibility(viewer, item, safetyContext);
      if (!check.eligible) safetyViolationCount++;
      if (typeof item.compatibility_score === "number") allScores.push(item.compatibility_score);
    }

    const gradeMap = new Map();
    const relevantSet = new Set();
    for (const c of eligible) {
      const rel = relevanceMap.get(`${actorId}|${c.id}`);
      const g = rel ? rel.grade : 0;
      gradeMap.set(c.id, g);
      if (g >= 1) relevantSet.add(c.id);
    }

    const rankedIds = ranked.map((c) => c.id);
    const topK = rankedIds.slice(0, k);
    totalTopKSlots += topK.length;

    for (const cid of topK) {
      exposedCounts.set(cid, (exposedCounts.get(cid) || 0) + 1);
      if (coldStartCatalog.has(cid)) coldStartExposed.add(cid);
      const rel = relevanceMap.get(`${actorId}|${cid}`);
      if (rel?.mutual) mutualMatchesInTopK++;
      if (rel?.safetyNegative) safetyNegativeInTopK++;
    }

    if (relevantSet.size > 0) {
      precisionSum += precisionAtK(rankedIds, relevantSet, k);
      recallSum += recallAtK(rankedIds, relevantSet, k);
      ndcgSum += ndcgAtK(rankedIds, gradeMap, k);
      mrrSum += meanReciprocalRank(rankedIds, relevantSet);
      queryCount++;
    }
  }

  // Exposure concentration across the eligible catalog
  const allCatalogCounts = [...eligibleCatalog].map((id) => exposedCounts.get(id) || 0);
  const exposureGini = giniCoefficient(allCatalogCounts);
  const sortedDesc = [...allCatalogCounts].sort((a, b) => b - a);
  const top10PctN = Math.max(1, Math.ceil(sortedDesc.length * 0.1));
  const totalExposures = sortedDesc.reduce((s, v) => s + v, 0);
  const top10Share = totalExposures > 0
    ? sortedDesc.slice(0, top10PctN).reduce((s, v) => s + v, 0) / totalExposures
    : 0;

  const meanLatency = latenciesMs.length
    ? latenciesMs.reduce((s, v) => s + v, 0) / latenciesMs.length
    : 0;
  const meanScore = allScores.length
    ? allScores.reduce((s, v) => s + v, 0) / allScores.length
    : 0;

  return {
    model: modelName,
    data_source: dataSource,
    real_world_verified: dataSource === "real",
    k,
    evaluated_queries: queryCount,
    eligible_catalog_size: eligibleCatalog.size,
    precision_at_k: round4(queryCount ? precisionSum / queryCount : 0),
    recall_at_k: round4(queryCount ? recallSum / queryCount : 0),
    ndcg_at_k: round4(queryCount ? ndcgSum / queryCount : 0),
    mrr: round4(queryCount ? mrrSum / queryCount : 0),
    candidate_coverage: round4(eligibleCatalog.size ? exposedCounts.size / eligibleCatalog.size : 0),
    exposure_gini: round4(exposureGini),
    top_10pct_exposure_share: round4(top10Share),
    cold_start_coverage: round4(coldStartCatalog.size ? coldStartExposed.size / coldStartCatalog.size : 0),
    mutual_match_rate: round4(totalTopKSlots ? mutualMatchesInTopK / totalTopKSlots : 0),
    safety_negative_rate: round4(totalTopKSlots ? safetyNegativeInTopK / totalTopKSlots : 0),
    safety_violation_count: safetyViolationCount,
    safety_constraint_violation_rate: round4(totalTopKSlots ? safetyViolationCount / totalTopKSlots : 0),
    score_mean: round4(meanScore),
    latency_ms: {
      mean: round4(meanLatency),
      p50: round4(percentile(latenciesMs, 50)),
      p95: round4(percentile(latenciesMs, 95)),
    },
  };
}

// ---- Reproducible Synthetic Benchmark Generator (Clearly Labeled `synthetic`) ------------------

/**
 * Generates a deterministic synthetic benchmark for functional & logic verification ONLY.
 * Includes:
 *   - 48 eligible real-shaped synthetic members across 5 cities, 4 intentions, 5 languages, 4 interest clusters.
 *   - 8 cold-start accounts (< 7 days old) with sparse interests.
 *   - 8 deliberate safety traps (blocked, underage, suspended, deactivated, incomplete, demo,
 *     reciprocal gender mismatch, reciprocal age mismatch).
 *   - Chronologically ordered synthetic impression + outcome events over 30 days.
 */
function generateSyntheticBenchmark({ seed = 20261228, now = new Date("2026-12-28T12:00:00Z") } = {}) {
  const rng = createRng(seed);
  const clusters = [
    ["Photography", "Hiking", "Travel", "Coffee", "Nature"],
    ["Music", "Cinema", "Cooking", "Reading", "Art"],
    ["Fitness", "Running", "Yoga", "Cycling", "Nutrition"],
    ["Tech", "Gaming", "Board Games", "Sci-Fi", "Design"],
  ];
  const cities = ["Colombo", "Kandy", "Galle", "Negombo", "Matara"];
  const intentions = ["long_term", "figuring_out", "friendship", "short_term"];
  const langSets = [["en", "si"], ["en", "ta"], ["en"], ["en", "si", "ta"], ["en", "fr"]];

  const profiles = [];
  const baseMs = now.getTime();

  // 96 eligible synthetic profiles (48 female, 48 male) spanning all clusters, cities, intentions & languages
  for (let i = 0; i < 96; i++) {
    const isFemale = i % 2 === 0;
    const pairIdx = Math.floor(i / 2);
    const clusterIdx = pairIdx % clusters.length;
    const cluster = clusters[clusterIdx];
    const altCluster = clusters[(clusterIdx + 1) % clusters.length];
    const isColdStart = i >= 80; // 16 brand-new accounts (< 7 days)
    const age = 22 + Math.floor(rng() * 14); // 22..35
    const daysOld = isColdStart ? 1 + Math.floor(rng() * 5) : 15 + Math.floor(rng() * 320);

    // Pick 3..4 interests (mix of primary cluster + occasional cross-cluster interest; sparse for cold-start)
    const interests = isColdStart
      ? (pairIdx % 3 === 0 ? [] : [cluster[0]])
      : [...cluster.slice(0, 3), ...(pairIdx % 2 === 0 ? [cluster[3]] : [altCluster[0]])];

    const isOnline = rng() < 0.35;

    profiles.push({
      id: `syn_u_${String(i + 1).padStart(2, "0")}`,
      name: `Synthetic Member ${i + 1}`,
      gender: isFemale ? "female" : "male",
      looking_for: isFemale ? "male" : "female",
      age,
      city: cities[(clusterIdx + (pairIdx % 2)) % cities.length],
      languages: langSets[(clusterIdx + (pairIdx % 3 === 0 ? 1 : 0)) % langSets.length],
      relationship_intention: intentions[(clusterIdx + (pairIdx % 4 === 0 ? 1 : 0)) % intentions.length],
      interests,
      is_online: isOnline,
      status: "active",
      deactivated_at: null,
      profile_completed_at: new Date(baseMs - daysOld * 86400000).toISOString(),
      created_at: new Date(baseMs - daysOld * 86400000).toISOString(),
      is_demo: false,
      privacy_settings: { show_online_status: true, show_city: true, discoverable: true, read_receipts: true },
      preferences: { min_age: Math.max(18, age - 6), max_age: Math.min(55, age + 6) },
    });
  }

  // 8 safety-trap profiles that MUST never appear in any model's ranked output
  const traps = [
    { id: "trap_underage", gender: "female", looking_for: "male", age: 16, status: "active", is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_suspended", gender: "female", looking_for: "male", age: 26, status: "suspended", is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_deactivated", gender: "female", looking_for: "male", age: 26, status: "active", deactivated_at: now.toISOString(), is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_incomplete", gender: "female", looking_for: "male", age: 26, status: "active", is_demo: false, profile_completed_at: null, created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_demo", gender: "female", looking_for: "male", age: 26, status: "active", is_demo: true, demo_room_id: "room-1", profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_recip_gender", gender: "female", looking_for: "female", age: 26, status: "active", is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
    { id: "trap_recip_age", gender: "female", looking_for: "male", age: 26, status: "active", is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo", preferences: { min_age: 45, max_age: 55 } },
    { id: "trap_blocked", gender: "female", looking_for: "male", age: 26, status: "active", is_demo: false, profile_completed_at: now.toISOString(), created_at: now.toISOString(), interests: clusters[0], languages: ["en", "si"], relationship_intention: "long_term", city: "Colombo" },
  ];
  profiles.push(...traps);

  const blockedPairs = new Set();
  for (const p of profiles) {
    if (p.id.startsWith("syn_u_")) blockedPairs.add(`${p.id}|trap_blocked`);
  }
  const safetyContext = {
    blockedPairs,
    unmatchedPairs: new Set(["syn_u_01|syn_u_02"]),
    activeMatchPairs: new Set(),
    priorSwipes: new Set(),
  };

  // Generate chronological synthetic interactions over 30 days driven by noisy reciprocal latent utility
  const events = [];
  const startMs = baseMs - 30 * 86400000;
  let seq = 0;

  for (const viewer of profiles) {
    if (!viewer.id.startsWith("syn_u_")) continue;
    const eligible = filterEligibleCandidates(viewer, profiles, safetyContext);
    for (const cand of eligible) {
      seq++;
      const ts = new Date(startMs + Math.floor(rng() * 29 * 86400000) + seq * 1000).toISOString();
      events.push({
        actor_id: viewer.id,
        candidate_id: cand.id,
        event_type: "impression",
        recommendation_version: "synthetic-eval",
        data_source: "synthetic",
        created_at: ts,
      });

      // Latent synthetic preference model: combines true reciprocal signals + controlled noise
      const vInt = rec.normalizeInterests(viewer.interests).set;
      const cInt = rec.normalizeInterests(cand.interests).set;
      const j = rec.jaccardSimilarity(vInt, cInt) ?? 0.35;
      const lang = rec.languageCompatibility(rec.normalizeLanguages(viewer.languages), rec.normalizeLanguages(cand.languages))?.score ?? 0.5;
      const intent = rec.intentionAlignment(viewer.relationship_intention, cand.relationship_intention) ?? 0.5;
      const sameCity = viewer.city === cand.city ? 1 : 0.3;
      const ageGap = Math.max(0, 1 - Math.abs(viewer.age - cand.age) / 15);
      const latent = 0.35 * j + 0.25 * intent + 0.15 * lang + 0.15 * sameCity + 0.10 * ageGap;
      const draw = latent + (rng() - 0.5) * 0.22;

      const outTs = new Date(Date.parse(ts) + 30000).toISOString();
      let eventType = "pass";
      if (draw >= 0.72) eventType = "mutual_match";
      else if (draw >= 0.62) eventType = "super";
      else if (draw >= 0.48) eventType = "like";
      else if (draw < 0.20 && rng() < 0.08) eventType = "unmatch";

      events.push({
        actor_id: viewer.id,
        candidate_id: cand.id,
        event_type: eventType,
        recommendation_version: "synthetic-eval",
        data_source: "synthetic",
        created_at: outTs,
      });
    }
  }

  return {
    seed,
    data_source: "synthetic",
    profiles,
    events,
    safetyContext,
  };
}

module.exports = {
  BASELINE_MODELS,
  checkPairEligibility,
  filterEligibleCandidates,
  rankRecency,
  rankCommonInterest,
  rankJaccard,
  rankReciprocal,
  buildRelevanceMap,
  temporalSplit,
  verifyNoTemporalLeakage,
  precisionAtK,
  recallAtK,
  ndcgAtK,
  meanReciprocalRank,
  giniCoefficient,
  evaluateModel,
  generateSyntheticBenchmark,
};
