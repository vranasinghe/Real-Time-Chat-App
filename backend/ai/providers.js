// UPG-06: Provider adapter interface for AI capabilities.
// Default provider is RuleBasedAiProvider (zero external network calls, zero paid API usage).
// Optional OpenAiCompatibleProvider can point at a self-hosted or owner-approved endpoint
// when AI_PROVIDER=openai_compatible + AI_PROVIDER_ENDPOINT + AI_PROVIDER_API_KEY are set.

const { getTimeoutMs, getMaxRetries } = require("./config");

class AiProviderError extends Error {
  constructor(message, code = "ai_provider_error", status = 502, retryable = false) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

class RuleBasedAiProvider {
  constructor() {
    this.name = "rule-based-v1";
    this.kind = "rule_based";
    this.configured = true;
    this.external = false;
  }

  async invoke() {
    // Rule-based provider never performs external network calls; capabilities run deterministic baselines.
    return { ok: true, mode: "rule_based", data: null, estimatedCostUsd: 0 };
  }
}

class OpenAiCompatibleProvider {
  constructor({ endpoint, apiKey, model = "gpt-4o-mini", name = "openai-compatible" } = {}) {
    this.endpoint = (endpoint || "").trim();
    this.apiKey = (apiKey || "").trim();
    this.model = model;
    this.name = name;
    this.kind = "external_llm";
    this.external = true;
    this.configured = Boolean(this.endpoint && this.apiKey);
  }

  async invoke({ systemPrompt, userPrompt, timeoutMs = getTimeoutMs(), maxRetries = getMaxRetries() }) {
    if (!this.configured) {
      throw new AiProviderError("External AI provider is not configured.", "ai_provider_not_configured", 503, false);
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();

      try {
        const res = await fetch(this.endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.model,
            temperature: 0.4,
            max_tokens: 400,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
        });

        if (res.status >= 500 || res.status === 429) {
          throw new AiProviderError("AI service is temporarily busy.", "ai_provider_unavailable", 503, true);
        }
        if (!res.ok) {
          throw new AiProviderError("AI provider rejected the request.", "ai_provider_error", 502, false);
        }

        const json = await res.json();
        const content = json?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw new AiProviderError("AI provider returned an empty response.", "ai_malformed_output", 502, false);
        }

        let parsed;
        try {
          parsed = JSON.parse(content);
        } catch {
          throw new AiProviderError("AI provider returned malformed structured output.", "ai_malformed_output", 502, false);
        }

        const totalTokens = Number(json?.usage?.total_tokens) || 0;
        const estimatedCostUsd = Number(((totalTokens / 1_000_000) * 0.3).toFixed(6));
        return { ok: true, mode: "external_llm", data: parsed, model: this.model, estimatedCostUsd };
      } catch (err) {
        if (err?.name === "AbortError") {
          lastErr = new AiProviderError("AI request timed out. Please try again.", "ai_timeout", 504, true);
        } else if (err instanceof AiProviderError) {
          lastErr = err;
        } else {
          lastErr = new AiProviderError("Could not reach AI provider.", "ai_network_error", 502, true);
        }
        if (!lastErr.retryable || attempt >= maxRetries) {
          throw lastErr;
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new AiProviderError("AI request failed.", "ai_provider_error", 502, false);
  }
}

function buildDefaultProvider() {
  const mode = (process.env.AI_PROVIDER || "rule_based").trim().toLowerCase();
  if (mode === "openai_compatible" && process.env.AI_PROVIDER_ENDPOINT && process.env.AI_PROVIDER_API_KEY) {
    return new OpenAiCompatibleProvider({
      endpoint: process.env.AI_PROVIDER_ENDPOINT,
      apiKey: process.env.AI_PROVIDER_API_KEY,
      model: process.env.AI_PROVIDER_MODEL || "gpt-4o-mini",
    });
  }
  return new RuleBasedAiProvider();
}

let activeProvider = buildDefaultProvider();

function getAiProvider() {
  return activeProvider;
}

function setAiProvider(provider) {
  activeProvider = provider || new RuleBasedAiProvider();
}

function resetAiProvider() {
  activeProvider = buildDefaultProvider();
}

module.exports = {
  AiProviderError,
  RuleBasedAiProvider,
  OpenAiCompatibleProvider,
  getAiProvider,
  setAiProvider,
  resetAiProvider,
};
