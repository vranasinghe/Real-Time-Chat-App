// The one place that talks to the AI provider (Claude API). Prompts and replies are never logged.

const config = require("../config");
const logger = require("../logger");

let client;
function getClient() {
  if (!client) {
    const Anthropic = require("@anthropic-ai/sdk");
    // Ends before the app gives up on the request (30 seconds, see mobile/lib/api.ts).
    client = new Anthropic({ apiKey: config.ai.apiKey, timeout: 25000, maxRetries: 0 });
  }
  return client;
}

const failure = () => Object.assign(new Error("The AI provider gave no usable answer"), { code: "ai_failed" });

function buildRequest({ system, input, schema }, model) {
  return {
    model,
    max_tokens: 4000,
    system,
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: JSON.stringify(input) }],
    // If the model declines, the provider lets another model answer. Models without this option ignore it.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  };
}

/** The JSON object in a finished reply. Throws ai_failed for anything else. */
function readResult(response) {
  const last = response.content.filter((block) => block.type === "text").at(-1);
  let result = null;
  if (response.stop_reason === "end_turn" && last) {
    try { result = JSON.parse(last.text); } catch { /* cut short */ }
  }
  if (!result || typeof result !== "object") throw failure();
  return result;
}

async function generate(ask) {
  let response;
  try {
    response = await getClient().beta.messages.create(buildRequest(ask, config.ai.model));
  } catch (err) {
    logger.warn("AI request failed", { error: err.name, status: err.status });
    throw failure();
  }
  try {
    return readResult(response);
  } catch (err) {
    logger.warn("AI reply was not usable", { stop: response.stop_reason });
    throw err;
  }
}

module.exports = { buildRequest, failure, generate, readResult };
