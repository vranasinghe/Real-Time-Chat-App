// UPG-06: Central AI configuration, feature-level kill switches, quotas, and limits.
// Provider credentials live strictly on the backend and are never exposed to clients.
// Paid external LLM APIs remain OFF by default until explicitly enabled by the owner.

const SUPPORTED_TONES = Object.freeze(["warm", "playful", "thoughtful", "concise"]);
const SUPPORTED_LANGUAGES = Object.freeze({
  en: {
    code: "en",
    label: "English",
    evaluation_status: "verified_rule_based_baseline",
  },
  si: {
    code: "si",
    label: "Sinhala",
    evaluation_status: "experimental_unverified_requires_native_review",
  },
  ta: {
    code: "ta",
    label: "Tamil",
    evaluation_status: "experimental_unverified_requires_native_review",
  },
});

const SMART_REPLY_MODES = Object.freeze([
  "suggested_replies",
  "grammar",
  "friendly",
  "formal",
  "concise",
]);

const PROFILE_ASSIST_ACTIONS = Object.freeze([
  "draft_bio",
  "improve_grammar",
  "completeness",
  "interest_suggestions",
]);

const LIMITS = Object.freeze({
  MAX_INPUT_CHARS: 1000,
  MAX_BIO_CHARS: 500,
  MAX_SUGGESTION_CHARS: 240,
  MAX_TRANSLATION_CHARS: 1500,
  MAX_SUGGESTIONS: 3,
  DEFAULT_TIMEOUT_MS: 12000,
  MAX_RETRIES: 1,
  HOURLY_QUOTA_DEFAULT: 40,
  DAILY_QUOTA_DEFAULT: 150,
  STARTERS_REGENERATE_PER_HOUR: 20,
});

function envFlag(name, defaultValue = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return defaultValue;
  return raw !== "false" && raw !== "0";
}

function envInt(name, fallback, min = 1, max = 100000) {
  const parsed = parseInt(process.env[name], 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function getFeatureFlags() {
  const master = envFlag("AI_ENABLED", true);
  return {
    enabled: master,
    conversation_starters: master && envFlag("AI_STARTERS_ENABLED", true),
    smart_replies: master && envFlag("AI_SMART_REPLIES_ENABLED", true),
    translation: master && envFlag("AI_TRANSLATION_ENABLED", true),
    profile_assistant: master && envFlag("AI_PROFILE_ASSISTANT_ENABLED", true),
    photo_quality: master && envFlag("AI_PHOTO_QUALITY_ENABLED", true),
  };
}

function getQuotas() {
  return {
    hourly: envInt("AI_HOURLY_QUOTA", LIMITS.HOURLY_QUOTA_DEFAULT, 1, 10000),
    daily: envInt("AI_DAILY_QUOTA", LIMITS.DAILY_QUOTA_DEFAULT, 1, 100000),
    startersHourly: envInt("AI_STARTERS_HOURLY_QUOTA", LIMITS.STARTERS_REGENERATE_PER_HOUR, 1, 1000),
  };
}

function getTimeoutMs() {
  return envInt("AI_TIMEOUT_MS", LIMITS.DEFAULT_TIMEOUT_MS, 200, 60000);
}

function getMaxRetries() {
  return envInt("AI_MAX_RETRIES", LIMITS.MAX_RETRIES, 0, 3);
}

module.exports = {
  SUPPORTED_TONES,
  SUPPORTED_LANGUAGES,
  SMART_REPLY_MODES,
  PROFILE_ASSIST_ACTIONS,
  LIMITS,
  getFeatureFlags,
  getQuotas,
  getTimeoutMs,
  getMaxRetries,
};
