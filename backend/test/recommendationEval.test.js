// Pure database-free unit tests for UPG-03: event validation, metrics, temporal split,
// 4-baseline comparison, personalization activation gates, and model governance/drift.
const test = require("node:test");
const assert = require("node:assert/strict");

const evMod = require("../recommendationEvents");
const evalMod = require("../recommendationEval");
const pers = require("../personalization");
const gov = require("../modelGovernance");

test("validateClientEventBatch enforces schema, rejects private chat fields, blocks outcome spoofing, and deduplicates", () => {
  const ok = evMod.validateClientEventBatch(
    {
      events: [
        { schema_version: "1", event_key: "imp:1", event_type: "impression", candidate_id: "u_2", recommendation_version: "content-v1", rank_position: 0, compatibility_score: 88 },
        { schema_version: "1", event_key: "imp:1", event_type: "impression", candidate_id: "u_2", recommendation_version: "content-v1", rank_position: 0, compatibility_score: 88 },
      ],
    },
    "u_1"
  );
  assert.equal(ok.error, undefined);
  assert.equal(ok.events.length, 1, "duplicate event_key within same batch is deduplicated");

  // Private message content strictly forbidden
  for (const field of ["message", "body", "chat_text", "plaintext"]) {
    const bad = evMod.validateClientEventBatch(
      { events: [{ event_type: "impression", candidate_id: "u_2", [field]: "hello private" }] },
      "u_1"
    );
    assert.match(bad.error, /private message content/i, `must reject "${field}"`);
  }

  // Clients cannot spoof authoritative outcome events
  assert.match(evMod.validateClientEventBatch({ event_type: "mutual_match", candidate_id: "u_2" }, "u_1").error, /impression/i);
  assert.match(evMod.validateClientEventBatch({ event_type: "like", candidate_id: "u_2" }, "u_1").error, /impression/i);

  // Bad schema version, self candidate, out-of-range rank/score, oversize batch
  assert.match(evMod.validateClientEventBatch({ schema_version: "99", event_type: "impression", candidate_id: "u_2" }, "u_1").error, /schema_version/i);
  assert.match(evMod.validateClientEventBatch({ event_type: "impression", candidate_id: "u_1" }, "u_1").error, /candidate_id/i);
  assert.match(evMod.validateClientEventBatch({ event_type: "impression", candidate_id: "u_2", rank_position: -1 }, "u_1").error, /rank_position/i);
  assert.match(evMod.validateClientEventBatch({ event_type: "impression", candidate_id: "u_2", compatibility_score: 101 }, "u_1").error, /compatibility_score/i);
  const tooMany = Array.from({ length: 26 }, (_, i) => ({ event_type: "impression", candidate_id: `u_${i + 2}` }));
  assert.match(evMod.validateClientEventBatch({ events: tooMany }, "u_1").error, /at most 25/i);
});

test("IR, exposure concentration, and graded relevance label functions compute exact values", () => {
  const relSet = new Set(["b", "d"]);
  const ranked = ["a", "b", "c", "d", "e"];
  assert.equal(evalMod.precisionAtK(ranked, relSet, 4), 0.5);
  assert.equal(evalMod.recallAtK(ranked, relSet, 4), 1.0);
  assert.equal(evalMod.meanReciprocalRank(ranked, relSet), 0.5); // first hit at index 1 (rank 2)

  // NDCG@3: ideal order [3, 1, 0], actual order [1, 3, 0]
  const grades = new Map([["a", 1], ["b", 3], ["c", 0]]);
  const perfect = evalMod.ndcgAtK(["b", "a", "c"], grades, 3);
  const swapped = evalMod.ndcgAtK(["a", "b", "c"], grades, 3);
  assert.equal(Math.round(perfect * 10000) / 10000, 1);
  assert.ok(swapped > 0 && swapped < 1);

  // Gini: equal exposure -> 0; single-item monopoly -> close to (n-1)/n
  assert.equal(evalMod.giniCoefficient([5, 5, 5, 5]), 0);
  assert.ok(evalMod.giniCoefficient([0, 0, 0, 0, 100]) >= 0.79);

  // Block/unmatch overrides earlier positive outcomes in relevance labels
  const relMap = evalMod.buildRelevanceMap([
    { actor_id: "u1", candidate_id: "u2", event_type: "impression" },
    { actor_id: "u1", candidate_id: "u2", event_type: "mutual_match" },
    { actor_id: "u1", candidate_id: "u2", event_type: "block" },
    { actor_id: "u1", candidate_id: "u3", event_type: "mutual_match" },
  ]);
  assert.equal(relMap.get("u1|u2").grade, -1);
  assert.equal(relMap.get("u1|u2").safetyNegative, true);
  assert.equal(relMap.get("u1|u2").mutual, false);
  assert.equal(relMap.get("u1|u3").grade, 3);
  assert.equal(relMap.get("u1|u3").mutual, true);
});

test("reproducible synthetic benchmark enforces zero temporal leakage and zero safety violations across all 4 baselines", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const bench = evalMod.generateSyntheticBenchmark({ seed: 20261228, now });
  assert.equal(bench.data_source, "synthetic");

  const splits = evalMod.temporalSplit(bench.events, { trainRatio: 0.6, valRatio: 0.2 });
  const leak = evalMod.verifyNoTemporalLeakage(splits);
  assert.equal(leak.ok, true, "temporal split must have zero chronological or pair leakage");
  assert.ok(splits.train.length > 0 && splits.validation.length > 0 && splits.test.length > 0);

  const results = {};
  for (const [name, fn] of Object.entries(evalMod.BASELINE_MODELS)) {
    const res = evalMod.evaluateModel({
      modelName: name,
      rankFn: fn,
      profiles: bench.profiles,
      evalEvents: splits.test,
      safetyContext: bench.safetyContext,
      k: 5,
      now,
      dataSource: "synthetic",
    });
    assert.equal(res.safety_violation_count, 0, `${name} must have zero safety violations`);
    assert.equal(res.safety_constraint_violation_rate, 0);
    assert.equal(res.data_source, "synthetic");
    assert.equal(res.real_world_verified, false, "synthetic eval must never claim real-world verification");
    assert.ok(res.latency_ms.p95 >= 0);
    results[name] = res;
  }

  // On synthetic preference scenarios, reciprocal ranking must outperform recency baseline
  assert.ok(
    results["content-v1"].ndcg_at_k > results["recency-v0"].ndcg_at_k,
    `expected content-v1 NDCG (${results["content-v1"].ndcg_at_k}) > recency-v0 (${results["recency-v0"].ndcg_at_k})`
  );
  assert.ok(
    results["content-v1"].mutual_match_rate >= results["recency-v0"].mutual_match_rate,
    "content-v1 mutual match rate should meet or exceed recency baseline"
  );
});

test("personalization activation gates block synthetic data and sparse interaction matrices (especially collaborative filtering)", () => {
  const bench = evalMod.generateSyntheticBenchmark({ seed: 20261228 });

  // Synthetic data is ALWAYS blocked from activating learned personalization
  const synGate = pers.checkPersonalizationEligibility({
    modelFamily: "logistic_regression",
    dataSource: "synthetic",
    events: bench.events,
  });
  assert.equal(synGate.eligible, false);
  assert.equal(synGate.fallback_version, "content-v1");
  assert.ok(synGate.reasons.some((r) => /synthetic/i.test(r)));

  // Real data with sparse density blocks collaborative filtering
  const sparseRealEvents = [];
  for (let i = 0; i < 1000; i++) {
    sparseRealEvents.push({
      actor_id: `r_u_${i}`,
      candidate_id: `r_c_${i}`,
      event_type: i % 2 === 0 ? "mutual_match" : "like",
      data_source: "real",
    });
  }
  const cfGate = pers.checkPersonalizationEligibility({
    modelFamily: "collaborative_filtering",
    dataSource: "real",
    events: sparseRealEvents,
  });
  assert.equal(cfGate.eligible, false, "CF must not activate when density/interactions are insufficient");
  assert.ok(cfGate.reasons.some((r) => /density/i.test(r)));
  assert.ok(cfGate.reasons.some((r) => /interactions/i.test(r)));
});

test("offline personalization models respect multi-objective safety utility and zero safety violations", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const bench = evalMod.generateSyntheticBenchmark({ seed: 20261228, now });
  const splits = evalMod.temporalSplit(bench.events);

  const tuned = pers.fitConstrainedWeights({
    profiles: bench.profiles,
    trainEvents: splits.train,
    valEvents: splits.validation,
    safetyContext: bench.safetyContext,
    k: 5,
    now,
    dataSource: "synthetic",
  });
  const weightSum = Object.values(tuned.weights).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(weightSum - 1) < 0.001);

  const logreg = pers.trainLogisticScorer({ profiles: bench.profiles, trainEvents: splits.train });
  assert.equal(logreg.model_family, "logistic_regression");
  assert.ok(logreg.weights.every((w) => w >= 0), "monotonic non-negative alignment weights");

  const logregEval = evalMod.evaluateModel({
    modelName: logreg.version,
    rankFn: (v, el) => pers.rankWithLogistic(logreg, v, el),
    profiles: bench.profiles,
    evalEvents: splits.test,
    safetyContext: bench.safetyContext,
    k: 5,
    now,
    dataSource: "synthetic",
  });
  assert.equal(logregEval.safety_violation_count, 0);
  assert.equal(logregEval.real_world_verified, false);
});

test("model governance enforces approver, zero safety violations, real-world verification, and drift detection", () => {
  // Missing approver rejected
  assert.equal(
    gov.validatePromotionCandidate(
      { version: "content-v2", model_family: "heuristic", fallback_version: "content-v1", evaluation_metadata: { safety_violation_rate: 0 } },
      { approver: "" }
    ).ok,
    false
  );

  // Synthetic-only learned model rejected from production promotion
  const synBlock = gov.validatePromotionCandidate(
    { version: "logreg-v1", model_family: "logistic_regression", fallback_version: "content-v1", evaluation_metadata: { safety_violation_rate: 0, real_world_verified: false } },
    { approver: "owner@dateza.app" }
  );
  assert.equal(synBlock.ok, false);
  assert.match(synBlock.reason, /real-world/i);

  // Real-world verified + zero safety violations + approver passes
  const realOk = gov.validatePromotionCandidate(
    { version: "logreg-v1", model_family: "logistic_regression", fallback_version: "content-v1", evaluation_metadata: { safety_violation_rate: 0, real_world_verified: true } },
    { approver: "owner@dateza.app" }
  );
  assert.equal(realOk.ok, true);

  // Drift detector flags mutual match drop, safety increase, high Gini, score shift, latency spike
  const drift = gov.detectDrift(
    { mutual_match_rate: 0.30, safety_negative_rate: 0.01, score_mean: 68 },
    { mutual_match_rate: 0.18, safety_negative_rate: 0.05, exposure_gini: 0.78, score_mean: 45, latency_p95_ms: 210, safety_violation_rate: 0 }
  );
  assert.equal(drift.drift_detected, true);
  assert.equal(drift.reasons.length, 5);

  const healthy = gov.detectDrift(
    { mutual_match_rate: 0.30, safety_negative_rate: 0.01, score_mean: 68 },
    { mutual_match_rate: 0.29, safety_negative_rate: 0.015, exposure_gini: 0.35, score_mean: 66, latency_p95_ms: 18, safety_violation_rate: 0 }
  );
  assert.equal(healthy.drift_detected, false);
});
