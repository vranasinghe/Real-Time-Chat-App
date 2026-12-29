// Reproducible offline recommendation evaluation CLI (UPG-03).
// Runs all 4 baseline models + personalization evaluation on the deterministic synthetic
// benchmark (clearly labeled `synthetic`; never claims real-world effectiveness).
//
// Usage: node scripts/run-rec-eval.js

const evalMod = require("../recommendationEval");
const pers = require("../personalization");
const gov = require("../modelGovernance");

function run() {
  const now = new Date("2026-12-28T12:00:00Z");
  const bench = evalMod.generateSyntheticBenchmark({ seed: 20261228, now });
  const splits = evalMod.temporalSplit(bench.events, { trainRatio: 0.6, valRatio: 0.2 });
  const leakageCheck = evalMod.verifyNoTemporalLeakage(splits);

  if (!leakageCheck.ok) {
    throw new Error(`Temporal leakage detected: ${JSON.stringify(leakageCheck)}`);
  }

  const k = 5;
  const baselineResults = [];
  for (const [name, fn] of Object.entries(evalMod.BASELINE_MODELS)) {
    baselineResults.push(
      evalMod.evaluateModel({
        modelName: name,
        rankFn: fn,
        profiles: bench.profiles,
        evalEvents: splits.test,
        safetyContext: bench.safetyContext,
        k,
        now,
        dataSource: "synthetic",
      })
    );
  }

  // Personalization offline experiments on synthetic train/val -> held-out test
  const tuned = pers.fitConstrainedWeights({
    profiles: bench.profiles,
    trainEvents: splits.train,
    valEvents: splits.validation,
    safetyContext: bench.safetyContext,
    k,
    now,
    dataSource: "synthetic",
  });
  const tunedTest = evalMod.evaluateModel({
    modelName: tuned.version,
    rankFn: (v, el, opts) => evalMod.rankReciprocal(v, el, { ...opts, weights: tuned.weights, includeDiversity: false }),
    profiles: bench.profiles,
    evalEvents: splits.test,
    safetyContext: bench.safetyContext,
    k,
    now,
    dataSource: "synthetic",
  });

  const logreg = pers.trainLogisticScorer({ profiles: bench.profiles, trainEvents: splits.train });
  const logregTest = evalMod.evaluateModel({
    modelName: logreg.version,
    rankFn: (v, el) => pers.rankWithLogistic(logreg, v, el),
    profiles: bench.profiles,
    evalEvents: splits.test,
    safetyContext: bench.safetyContext,
    k,
    now,
    dataSource: "synthetic",
  });

  // Activation eligibility checks (demonstrating strict real-data & density gates)
  const activationGates = {
    weight_tuned: pers.checkPersonalizationEligibility({ modelFamily: "weight_tuned", dataSource: "synthetic", events: bench.events }),
    logistic_regression: pers.checkPersonalizationEligibility({ modelFamily: "logistic_regression", dataSource: "synthetic", events: bench.events }),
    collaborative_filtering: pers.checkPersonalizationEligibility({ modelFamily: "collaborative_filtering", dataSource: "synthetic", events: bench.events }),
  };

  // Governance check: synthetic-only learned model must be blocked from production promotion
  const logregPromoCheck = gov.validatePromotionCandidate(
    {
      version: logreg.version,
      model_family: "logistic_regression",
      fallback_version: "content-v1",
      evaluation_metadata: { safety_violation_rate: logregTest.safety_constraint_violation_rate, real_world_verified: false },
    },
    { approver: "owner@dateza.app" }
  );

  const report = {
    generated_at: now.toISOString(),
    data_source: "synthetic",
    real_world_effectiveness: "UNVERIFIED (no authorized real-user production interaction dataset available in repository)",
    seed: bench.seed,
    dataset_summary: {
      total_profiles: bench.profiles.length,
      eligible_profiles: bench.profiles.filter((p) => p.id.startsWith("syn_u_")).length,
      safety_trap_profiles: bench.profiles.filter((p) => p.id.startsWith("trap_")).length,
      total_events: bench.events.length,
      train_events: splits.train.length,
      validation_events: splits.validation.length,
      test_events: splits.test.length,
      leakage_check: leakageCheck,
    },
    baselines_test_split: baselineResults,
    personalization_offline_experiments: {
      weight_tuned: { weights: tuned.weights, test_metrics: tunedTest },
      logistic_regression: { model: logreg, test_metrics: logregTest },
    },
    activation_gates: activationGates,
    governance_promotion_check_synthetic_logreg: logregPromoCheck,
    embedding_policy: pers.EMBEDDING_POLICY,
  };

  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  run();
}

module.exports = { run };
