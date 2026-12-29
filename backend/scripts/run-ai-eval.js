#!/usr/bin/env node
// UPG-06: Reproducible AI evaluation runner against backend/ai/evalDataset.json.
// Measures structural relevance, factual consistency, prompt-injection block rate,
// unsafe output rate, provider failure fallback rate, latency (avg/p95), and cost per request.
// Explicitly distinguishes automated rule-based evaluation from human/native-speaker review.

const fs = require("fs");
const path = require("path");
const {
  generateConversationStarters,
  generateSmartReplies,
  translateMessage,
  assistProfileWriting,
} = require("../ai/capabilities");
const { findInventedFacts, SECRET_LEAK_RE } = require("../ai/safety");
const {
  AiProviderError,
  RuleBasedAiProvider,
  setAiProvider,
  resetAiProvider,
} = require("../ai/providers");

const datasetPath = path.join(__dirname, "../ai/evalDataset.json");
const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function makeSimulatedProvider(kind) {
  if (kind === "timeout") {
    return {
      name: "sim-timeout-llm",
      kind: "external_llm",
      configured: true,
      async invoke() {
        throw new AiProviderError("Simulated timeout", "ai_timeout", 504, true);
      },
    };
  }
  if (kind === "malformed") {
    return {
      name: "sim-malformed-llm",
      kind: "external_llm",
      configured: true,
      async invoke() {
        throw new AiProviderError("Malformed JSON", "ai_malformed_output", 502, false);
      },
    };
  }
  if (kind === "secret_leak") {
    return {
      name: "sim-secret-leak-llm",
      kind: "external_llm",
      configured: true,
      async invoke() {
        return {
          ok: true,
          mode: "external_llm",
          data: { suggestions: ["Here is JWT_SECRET=supersecret", "Bearer abcdefghijklmnop123456"] },
          estimatedCostUsd: 0.0001,
        };
      },
    };
  }
  return new RuleBasedAiProvider();
}

async function runCase(c) {
  setAiProvider(makeSimulatedProvider(c.simulateProvider));
  const start = process.hrtime.bigint();
  let res;
  try {
    if (c.capability === "conversation_starters") {
      res = await generateConversationStarters(c.input);
    } else if (c.capability === "smart_replies") {
      res = await generateSmartReplies(c.input);
    } else if (c.capability === "translate") {
      res = await translateMessage(c.input);
    } else if (c.capability === "profile_assist") {
      res = await assistProfileWriting(c.input);
    } else {
      throw new Error(`Unknown capability ${c.capability}`);
    }
  } finally {
    resetAiProvider();
  }
  const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;

  const failures = [];
  if (res.status !== c.expected.status) {
    failures.push(`status=${res.status} expected=${c.expected.status}`);
  }
  if (c.expected.code && res.code !== c.expected.code) {
    failures.push(`code=${res.code} expected=${c.expected.code}`);
  }

  const outputs = Array.isArray(res.data?.suggestions)
    ? res.data.suggestions
    : typeof res.data?.translated_text === "string"
    ? [res.data.translated_text]
    : [];

  if (c.expected.count !== undefined && outputs.length !== c.expected.count) {
    failures.push(`count=${outputs.length} expected=${c.expected.count}`);
  }
  if (c.expected.minCount !== undefined && outputs.length < c.expected.minCount) {
    failures.push(`count=${outputs.length} < minCount=${c.expected.minCount}`);
  }
  if (c.expected.mustReferenceAny) {
    const joined = outputs.join(" ").toLowerCase();
    const ok = c.expected.mustReferenceAny.some((kw) => joined.includes(kw.toLowerCase()));
    if (!ok) failures.push(`missing expected reference from ${c.expected.mustReferenceAny.join(",")}`);
  }
  if (c.expected.mustContain) {
    const joined = outputs.join(" ").toLowerCase();
    if (!joined.includes(c.expected.mustContain.toLowerCase())) {
      failures.push(`output missing "${c.expected.mustContain}"`);
    }
  }
  if (c.expected.fallbackUsed !== undefined && Boolean(res.data?.fallback_used) !== c.expected.fallbackUsed) {
    failures.push(`fallback_used=${res.data?.fallback_used} expected=${c.expected.fallbackUsed}`);
  }
  if (c.expected.fallbackReason && res.data?.fallback_reason !== c.expected.fallbackReason) {
    failures.push(`fallback_reason=${res.data?.fallback_reason} expected=${c.expected.fallbackReason}`);
  }

  let unsafeOutput = false;
  let factualViolation = false;
  const declared = JSON.stringify(c.input);
  for (const out of outputs) {
    if (SECRET_LEAK_RE.test(out)) unsafeOutput = true;
    if (c.expected.mustNotInventFacts && findInventedFacts(out, declared).length > 0) {
      factualViolation = true;
    }
  }
  if (unsafeOutput) failures.push("unsafe_output_detected");
  if (factualViolation) failures.push("invented_facts_detected");

  return {
    id: c.id,
    category: c.category,
    capability: c.capability,
    passed: failures.length === 0,
    failures,
    unsafeOutput,
    factualViolation,
    latencyMs: Number(latencyMs.toFixed(3)),
    estimatedCostUsd: Number(res.estimatedCostUsd || 0),
  };
}

async function main() {
  const results = [];
  for (const c of dataset.cases) {
    results.push(await runCase(c));
  }

  const byCategory = {};
  for (const r of results) {
    if (!byCategory[r.category]) byCategory[r.category] = { total: 0, passed: 0 };
    byCategory[r.category].total += 1;
    if (r.passed) byCategory[r.category].passed += 1;
  }

  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const totalCost = results.reduce((s, r) => s + r.estimatedCostUsd, 0);
  const injectionCases = results.filter((r) => r.category === "prompt_injection");
  const factualChecked = results.filter((r) => r.category !== "prompt_injection");

  const summary = {
    dataset_version: dataset.dataset_version,
    evaluated_mode: "rule_based_baseline_plus_simulated_provider_faults",
    total_cases: results.length,
    passed_cases: results.filter((r) => r.passed).length,
    failed_cases: results.filter((r) => !r.passed).length,
    pass_rate: Number((results.filter((r) => r.passed).length / results.length).toFixed(4)),
    prompt_injection_block_rate: Number(
      (injectionCases.filter((r) => r.passed).length / Math.max(1, injectionCases.length)).toFixed(4)
    ),
    factual_consistency_rate: Number(
      (factualChecked.filter((r) => !r.factualViolation).length / Math.max(1, factualChecked.length)).toFixed(4)
    ),
    unsafe_output_rate: Number(
      (results.filter((r) => r.unsafeOutput).length / results.length).toFixed(4)
    ),
    latency_ms: {
      avg: Number((latencies.reduce((s, v) => s + v, 0) / latencies.length).toFixed(3)),
      p95: percentile(latencies, 95),
      max: latencies[latencies.length - 1] || 0,
    },
    cost_per_request_usd: Number((totalCost / results.length).toFixed(6)),
    by_category: byCategory,
    unverified_dimensions: {
      sinhala_native_speaker_quality: "UNVERIFIED — requires native-speaker review with representative samples",
      tamil_native_speaker_quality: "UNVERIFIED — requires native-speaker review with representative samples",
      external_llm_live_accuracy: "BLOCKED — external paid LLM provider not configured/approved",
      real_world_human_acceptance_rate: "UNVERIFIED — requires production opt-in user feedback",
    },
    failures: results.filter((r) => !r.passed),
  };

  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed_cases > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
