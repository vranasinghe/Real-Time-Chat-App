// Pure client unit tests for UPG-06 AI assistant helpers.
import test from "node:test";
import assert from "node:assert/strict";

import {
  applyEditableDraft,
  formatAiSourceBadge,
  removeLocalTranslation,
  summarizePhotoQuality,
  upsertLocalTranslation,
} from "../lib/aiHelpers.ts";

test("formatAiSourceBadge transparently distinguishes rule-based templates, fallbacks, phrasebook, and LLM", () => {
  assert.equal(formatAiSourceBadge("rule_based", false), "Rule-based template");
  assert.equal(formatAiSourceBadge("rule_based", true), "Rule-based fallback");
  assert.equal(formatAiSourceBadge("llm", false), "AI-assisted");
  assert.equal(formatAiSourceBadge("local_phrasebook", false), "Local phrasebook");
  assert.equal(formatAiSourceBadge("deterministic", false), "Deterministic check");
});

test("applyEditableDraft trims and bounds draft text without sending", () => {
  assert.equal(applyEditableDraft("  Hey Maya!  "), "Hey Maya!");
  assert.equal(applyEditableDraft("a".repeat(2500), 500).length, 500);
});

test("local translations store translated text separately while preserving original message text", () => {
  let state = {};
  state = upsertLocalTranslation(state, {
    messageId: "42",
    originalText: "kohomada oyata",
    translatedText: "Hello, how are you?",
    targetLanguage: "en",
    source: "local_phrasebook",
    partial: false,
  });
  assert.equal(state["42"].originalText, "kohomada oyata");
  assert.equal(state["42"].translatedText, "Hello, how are you?");
  state = removeLocalTranslation(state, "42");
  assert.equal(state["42"], undefined);
});

test("summarizePhotoQuality separates blocking issues from non-blocking warnings", () => {
  const blocked = summarizePhotoQuality({
    ok: false,
    method: "deterministic",
    format: "image/png",
    bytes: 500,
    sha256: "abc",
    dimensions: { width: 200, height: 200 },
    duplicate: false,
    blur_check: { status: "ok", metric: 12, method: "png_luminance_gradient" },
    issues: [{ code: "insufficient_resolution", message: "Resolution is too low" }],
    warnings: [],
    attributes_inferred: false,
  });
  assert.equal(blocked.blocking, true);
  assert.equal(blocked.messages.length, 1);

  const warned = summarizePhotoQuality({
    ok: true,
    method: "deterministic",
    format: "image/png",
    bytes: 50000,
    sha256: "def",
    dimensions: { width: 500, height: 500 },
    duplicate: false,
    blur_check: { status: "likely_blurry", metric: 1.2, method: "png_luminance_gradient" },
    issues: [],
    warnings: [{ code: "likely_blurry", message: "Photo looks soft" }],
    attributes_inferred: false,
  });
  assert.equal(warned.blocking, false);
  assert.equal(warned.messages.length, 1);
});
