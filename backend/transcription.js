// Optional, consent-gated, ephemeral voice transcription service (UPG-05 §5).
//
// Privacy & truthfulness invariants:
//   - Requires explicit per-request `consent_confirmed === true` before processing.
//   - Processes ONLY the single user-selected recording decrypted on the user's device.
//   - NEVER persists uploaded audio or transcripts to PostgreSQL, disk, or logs.
//   - Fails closed cleanly (`503 transcription_not_configured`) unless an approved local or
//     managed transcription provider is explicitly configured via environment variables.
//   - Enforces strict timeout (`504 transcription_timeout`).
//   - Clearly distinguishes English (`en`) from Sinhala (`si`) and Tamil (`ta`), which
//     require native-speaker accuracy evaluation before being claimed as production-verified.

const express = require("express");
const rateLimit = require("express-rate-limit");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { requireEligible } = require("./eligibility");
const { normalizeCodec, MAX_VOICE_PLAINTEXT_BYTES } = require("./voiceNotes");

const SUPPORTED_LANGUAGES = Object.freeze({
  en: { code: "en", label: "English", evaluation_status: "supported_when_provider_configured" },
  si: { code: "si", label: "Sinhala", evaluation_status: "experimental_unverified_requires_native_review" },
  ta: { code: "ta", label: "Tamil", evaluation_status: "experimental_unverified_requires_native_review" },
});

const DEFAULT_TIMEOUT_MS = Math.max(1000, parseInt(process.env.TRANSCRIPTION_TIMEOUT_MS, 10) || 15000);

class TranscriptionError extends Error {
  constructor(message, code, status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Fail-closed default provider when no local/approved transcription engine is configured. */
class DisabledTranscriptionProvider {
  constructor() {
    this.name = "disabled";
    this.configured = false;
  }
  async transcribe() {
    throw new TranscriptionError(
      "Voice transcription is not enabled on this server yet. Configure an approved local or external speech-to-text provider.",
      "transcription_not_configured",
      503
    );
  }
}

/**
 * Optional local/self-hosted Whisper HTTP bridge (e.g. faster-whisper / whisper.cpp server).
 * Activated ONLY when TRANSCRIPTION_PROVIDER=whisper_http and TRANSCRIPTION_ENDPOINT is set.
 */
class HttpWhisperTranscriptionProvider {
  constructor({ endpoint, apiKey = null, model = "whisper-small", timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.name = "whisper_http";
    this.endpoint = endpoint;
    this.apiKey = apiKey;
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.configured = Boolean(endpoint);
  }

  async transcribe({ audioBuffer, codec, language, timeoutMs = this.timeoutMs }) {
    if (!this.configured) {
      throw new TranscriptionError("Transcription endpoint is not configured.", "transcription_not_configured", 503);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const form = new FormData();
      const ext = codec.split("/")[1] || "webm";
      form.append("file", new Blob([audioBuffer], { type: codec }), `voice.${ext}`);
      form.append("model", this.model);
      if (language) form.append("language", language);

      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
        body: form,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new TranscriptionError(`Transcription provider returned HTTP ${res.status}.`, "transcription_provider_error", 502);
      }
      const data = await res.json();
      const text = typeof data?.text === "string" ? data.text.trim() : "";
      return {
        text,
        language,
        model: this.model,
        provider: this.name,
      };
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new TranscriptionError("Transcription timed out. Please try again.", "transcription_timeout", 504);
      }
      if (err instanceof TranscriptionError) throw err;
      throw new TranscriptionError("Transcription service unavailable.", "transcription_provider_error", 502);
    } finally {
      clearTimeout(timer);
    }
  }
}

function createDefaultProvider() {
  if (process.env.TRANSCRIPTION_PROVIDER === "whisper_http" && process.env.TRANSCRIPTION_ENDPOINT) {
    return new HttpWhisperTranscriptionProvider({
      endpoint: process.env.TRANSCRIPTION_ENDPOINT,
      apiKey: process.env.TRANSCRIPTION_API_KEY || null,
      model: process.env.TRANSCRIPTION_MODEL || "whisper-small",
    });
  }
  return new DisabledTranscriptionProvider();
}

let activeProvider = createDefaultProvider();

function setTranscriptionProvider(provider) {
  activeProvider = provider || new DisabledTranscriptionProvider();
}

function getTranscriptionProvider() {
  return activeProvider;
}

const transcribeLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.TRANSCRIBE_RATE_LIMIT, 10) || 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many transcription requests. Please try again later.", code: "rate_limited" },
});

const router = express.Router();

// GET /api/voice/transcribe/status — truthful disclosure of provider availability & supported languages
router.get("/status", authenticateToken, requireEligible, (req, res) => {
  res.set("Cache-Control", "no-store").json({
    enabled: Boolean(activeProvider.configured),
    provider: activeProvider.name,
    retention_policy: "ephemeral_no_server_storage",
    languages: Object.values(SUPPORTED_LANGUAGES),
  });
});

// POST /api/voice/transcribe — ephemeral, consent-gated transcription of one selected voice note
router.post(
  "/",
  transcribeLimiter,
  authenticateToken,
  requireEligible,
  express.json({ limit: "4.5mb" }),
  async (req, res) => {
    const { audio_base64: audioBase64, codec: rawCodec, language: rawLang = "en", consent_confirmed: consentConfirmed } = req.body ?? {};

    if (consentConfirmed !== true) {
      return res.status(400).json({
        code: "consent_required",
        error: "Explicit consent is required before sending a voice recording for transcription.",
      });
    }

    const langKey = typeof rawLang === "string" ? rawLang.trim().toLowerCase() : "";
    const langInfo = SUPPORTED_LANGUAGES[langKey];
    if (!langInfo) {
      return res.status(400).json({
        code: "unsupported_language",
        error: `Unsupported language "${langKey}". Supported codes: ${Object.keys(SUPPORTED_LANGUAGES).join(", ")}.`,
        supported_languages: Object.keys(SUPPORTED_LANGUAGES),
      });
    }

    const codec = normalizeCodec(rawCodec);
    if (!codec) {
      return res.status(400).json({ code: "unsupported_codec", error: "Unsupported audio codec for transcription." });
    }

    if (typeof audioBase64 !== "string" || !audioBase64.trim()) {
      return res.status(400).json({ code: "invalid_audio", error: "Audio data is required." });
    }

    const cleanB64 = audioBase64.replace(/^data:[^;]+;base64,/, "").trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
      return res.status(400).json({ code: "invalid_audio", error: "Audio payload must be valid base64." });
    }
    const audioBuffer = Buffer.from(cleanB64, "base64");
    if (!audioBuffer.length || audioBuffer.length > MAX_VOICE_PLAINTEXT_BYTES) {
      return res.status(413).json({ code: "voice_too_large", error: "Audio recording exceeds the 3 MB transcription limit." });
    }

    try {
      const result = await activeProvider.transcribe({
        audioBuffer,
        codec,
        language: langInfo.code,
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });

      res.set("Cache-Control", "no-store").status(200).json({
        text: result.text,
        language: langInfo.code,
        language_evaluation_status: langInfo.evaluation_status,
        provider: result.provider,
        model: result.model ?? null,
        stored: false,
      });
    } catch (err) {
      if (err instanceof TranscriptionError) {
        return res.status(err.status).json({ code: err.code, error: err.message });
      }
      logger.error("voice transcription failed", err);
      return res.status(500).json({ code: "transcription_failed", error: "Could not transcribe voice note." });
    }
  }
);

module.exports = {
  router,
  SUPPORTED_LANGUAGES,
  TranscriptionError,
  DisabledTranscriptionProvider,
  HttpWhisperTranscriptionProvider,
  setTranscriptionProvider,
  getTranscriptionProvider,
};
