#!/usr/bin/env node
// UPG-07: Reproducible evaluation of rule-based scam detector & behavioral risk engine.
// Computes Precision, Recall, F1, FPR, FNR, language-specific metrics, legitimate high-activity
// false-positive rate, and report-abuse resistance on the synthetic scenario dataset.

const fs = require("fs");
const path = require("path");
const { analyzeTextForScam } = require("../safety/scamDetector");
const { evaluateRiskSignals } = require("../safety/riskEngine");

const dataset = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../safety/evalDataset.json"), "utf8")
);

function classificationMetrics(pairs) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const { expected, predicted } of pairs) {
    if (expected && predicted) tp++;
    else if (!expected && predicted) fp++;
    else if (!expected && !predicted) tn++;
    else fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const fpr = fp + tn > 0 ? fp / (fp + tn) : 0;
  const fnr = fn + tp > 0 ? fn / (fn + tp) : 0;
  return {
    total: pairs.length,
    tp, fp, tn, fn,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    fpr: Number(fpr.toFixed(4)),
    fnr: Number(fnr.toFixed(4)),
  };
}

const scamPairs = dataset.scam_text_cases.map((c) => {
  const out = analyzeTextForScam(c.text);
  return { ...c, expected: c.label === 1, predicted: out.suspicious, severity: out.severity };
});

const byLang = {};
for (const row of scamPairs) {
  if (!byLang[row.lang]) byLang[row.lang] = [];
  byLang[row.lang].push(row);
}
const scamByLanguage = {};
for (const [lang, rows] of Object.entries(byLang)) {
  scamByLanguage[lang] = classificationMetrics(rows);
}

const riskPairs = dataset.risk_engine_cases.map((c) => {
  const out = evaluateRiskSignals(c.signals);
  return {
    id: c.id,
    scenario: c.scenario,
    expected: c.expected_high_risk,
    predicted: out.level === "high",
    score: out.score,
    level: out.level,
    reasons: out.reasons,
  };
});

const report = {
  dataset_version: dataset.dataset_version,
  evaluation_scope: "synthetic_rule_verification_only_not_real_world_accuracy",
  scam_detector: {
    overall: classificationMetrics(scamPairs),
    by_language: scamByLanguage,
  },
  risk_engine: {
    overall: classificationMetrics(riskPairs),
    legitimate_high_activity_false_positives: riskPairs.filter(
      (r) => r.scenario === "legitimate_high_activity" && r.predicted
    ).length,
    cases: riskPairs,
  },
  ml_classifier_status: "DEFERRED_BLOCKED — No authorized labeled production fraud dataset exists; supervised ML (Logistic Regression / Random Forest / GBDT / Isolation Forest) intentionally not trained on synthetic labels.",
  unverified_real_world_dimensions: [
    "Real-world scam precision/recall on live traffic (UNVERIFIED)",
    "Manual moderator review overturn rate on production reports (UNVERIFIED)",
    "Regional Sinhala/Tamil colloquial scam phrasing coverage (UNVERIFIED — requires native-speaker & moderator review)",
  ],
};

console.log(JSON.stringify(report, null, 2));

if (report.scam_detector.overall.fp > 0 || report.scam_detector.overall.fn > 0 || report.risk_engine.overall.fp > 0 || report.risk_engine.overall.fn > 0) {
  process.exit(1);
}
