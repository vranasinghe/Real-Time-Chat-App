// UPG-06: Member-facing AI assistant REST API.
//
// Mounted at:
//   POST /api/ai/photo-quality   (adult)    deterministic photo format/resolution/blur/duplicate check (8 MB body limit)
//   GET  /api/ai/status          (session)  feature flags, provider mode, languages, remaining user quota
//   POST /api/ai/starters        (eligible) conversation starters from shared interests & public profile ONLY
//   POST /api/ai/smart-replies   (eligible) reply suggestions & rewrites (explicit consent required, never auto-sends)
//   POST /api/ai/translate       (eligible) user-initiated translation (explicit consent required, preserves original)
//   POST /api/ai/profile-assist  (session)  bio drafting, grammar, completeness, interest suggestions (never auto-saves)
//
// Privacy & Security invariants:
//   - Never exposes provider credentials.
//   - Never caches private message plaintext.
//   - Never reads private chat history for starters.
//   - Never mutates matches, messages, profiles, or account status.

const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const logger = require("../logger");
const { authenticateToken } = require("../auth");
const eligibility = require("../eligibility");
const { requireAdult, requireEligible } = eligibility;
const { findMatch } = require("../memberSafety");
const { toPublicProfile } = require("../profiles");
const { getFeatureFlags, SUPPORTED_LANGUAGES, SUPPORTED_TONES, SMART_REPLY_MODES, PROFILE_ASSIST_ACTIONS } = require("./config");
const { getAiProvider } = require("./providers");
const { checkUserQuota, recordUsage } = require("./telemetry");
const {
  generateConversationStarters,
  generateSmartReplies,
  translateMessage,
  assistProfileWriting,
} = require("./capabilities");
const { analyzePhotoBuffer } = require("./photoQuality");

const router = express.Router();
const photoQualityRouter = express.Router();

const aiLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.AI_RATE_LIMIT, 10) || 60,
  message: { code: "rate_limited", error: "Too many AI assistant requests. Please try again in a few minutes." },
  standardHeaders: true,
  legacyHeaders: false,
});

const photoCheckLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.AI_PHOTO_RATE_LIMIT, 10) || 40,
  message: { code: "rate_limited", error: "Too many photo quality checks. Please try again shortly." },
  standardHeaders: true,
  legacyHeaders: false,
});

function noStore(_req, res, next) {
  res.set("Cache-Control", "private, no-store, max-age=0");
  next();
}

router.use(noStore);
photoQualityRouter.use(noStore);

// Route: AI capability status & user quota summary (never exposes provider keys or endpoints)
router.get("/status", authenticateToken, async (req, res) => {
  try {
    const flags = getFeatureFlags();
    const provider = getAiProvider();
    const quota = await checkUserQuota(req.user.id, "status");
    res.status(200).json({
      features: flags,
      provider_mode: provider.kind,
      external_llm_enabled: provider.kind === "external_llm" && provider.configured,
      languages: SUPPORTED_LANGUAGES,
      tones: SUPPORTED_TONES,
      smart_reply_modes: SMART_REPLY_MODES,
      profile_assist_actions: PROFILE_ASSIST_ACTIONS,
      quota: {
        remaining: quota.remaining || { hourly: 0, daily: 0, startersHourly: 0 },
        limits: quota.quotas,
      },
      privacy: {
        private_text_stored: false,
        private_text_cached: false,
        autonomous_messaging_allowed: false,
        explicit_consent_required_for_private_text: true,
      },
    });
  } catch (err) {
    logger.error("ai status error", err);
    res.status(500).json({ error: "Could not load AI assistant status." });
  }
});

// Route: Conversation starters for an active match (public profile + shared interests only; zero chat history)
router.post("/starters", aiLimiter, authenticateToken, requireEligible, async (req, res) => {
  const start = Date.now();
  const flags = getFeatureFlags();
  if (!flags.conversation_starters) {
    await recordUsage({ userId: req.user.id, capability: "conversation_starters", provider: getAiProvider().name, mode: "rule_based", status: "disabled", latencyMs: Date.now() - start });
    return res.status(503).json({ code: "feature_disabled", error: "Conversation starters are currently disabled." });
  }

  const matchId = typeof req.body?.match_id === "string" ? req.body.match_id.trim() : "";
  if (!matchId || matchId.length > 255) {
    return res.status(400).json({ code: "match_id_required", error: "match_id is required." });
  }

  try {
    const quota = await checkUserQuota(req.user.id, "conversation_starters");
    if (!quota.allowed) {
      await recordUsage({ userId: req.user.id, capability: "conversation_starters", provider: getAiProvider().name, mode: "rule_based", status: "quota_exceeded", latencyMs: Date.now() - start });
      return res.status(429).json({ code: quota.code, error: quota.error });
    }

    const match = await findMatch(db.query, matchId, req.user.id);
    if (!match) {
      return res.status(403).json({ code: "access_denied", error: "Access denied to this match." });
    }
    const otherId = match.user_a === req.user.id ? match.user_b : match.user_a;

    const [myRow, otherRow] = await Promise.all([
      db.query(
        "SELECT id, name, interests, languages, relationship_intention FROM profiles WHERE id = $1",
        [req.user.id]
      ),
      db.query(
        `SELECT p.id, p.name, p.bio, p.interests, p.languages, p.relationship_intention,
                CASE WHEN COALESCE((p.privacy_settings->>'show_city')::boolean, true) THEN p.city ELSE NULL END AS city
         FROM profiles p
         WHERE p.id = $1 AND ${eligibility.candidateSql("p")}`,
        [otherId]
      ),
    ]);
    if (!otherRow.rows[0]) {
      return res.status(403).json({ code: "unavailable", error: "This match is not available." });
    }

    // Strictly pass only public profile fields — NEVER private email, birthdate, coordinates, or chat history.
    const safePartner = toPublicProfile(otherRow.rows[0]);
    const result = await generateConversationStarters({
      myProfile: myRow.rows[0],
      partnerProfile: safePartner,
      language: req.body?.language || "en",
      tone: req.body?.tone || "warm",
      seed: req.body?.seed || 0,
    });

    const latencyMs = Date.now() - start;
    if (result.status !== 200) {
      await recordUsage({ userId: req.user.id, capability: "conversation_starters", provider: getAiProvider().name, mode: "rule_based", status: "unsupported", latencyMs });
      return res.status(result.status).json({ code: result.code, error: result.error });
    }

    const outputChars = (result.data.suggestions || []).join(" ").length;
    await recordUsage({
      userId: req.user.id,
      capability: "conversation_starters",
      provider: result.provider,
      mode: result.mode,
      status: result.telemetryStatus || "ok",
      latencyMs,
      inputChars: (safePartner.bio || "").length,
      outputChars,
      estimatedCostUsd: result.estimatedCostUsd || 0,
    });

    res.status(200).json(result.data);
  } catch (err) {
    logger.error("ai starters error", err);
    await recordUsage({ userId: req.user.id, capability: "conversation_starters", provider: getAiProvider().name, mode: "rule_based", status: "error", latencyMs: Date.now() - start });
    res.status(500).json({ error: "Could not generate conversation starters right now." });
  }
});

// Route: Smart replies & message rewrites (explicit consent required; never sends messages)
router.post("/smart-replies", aiLimiter, authenticateToken, requireEligible, async (req, res) => {
  const start = Date.now();
  const flags = getFeatureFlags();
  const mode = typeof req.body?.mode === "string" ? req.body.mode.trim().toLowerCase() : "suggested_replies";
  const capability = mode === "suggested_replies" ? "smart_replies" : "rewrite";

  if (!flags.smart_replies) {
    await recordUsage({ userId: req.user.id, capability, provider: getAiProvider().name, mode: "rule_based", status: "disabled", latencyMs: Date.now() - start });
    return res.status(503).json({ code: "feature_disabled", error: "Smart replies are currently disabled." });
  }

  try {
    const quota = await checkUserQuota(req.user.id, capability);
    if (!quota.allowed) {
      await recordUsage({ userId: req.user.id, capability, provider: getAiProvider().name, mode: "rule_based", status: "quota_exceeded", latencyMs: Date.now() - start });
      return res.status(429).json({ code: quota.code, error: quota.error });
    }

    const inputText = typeof req.body?.text === "string" ? req.body.text : "";
    const result = await generateSmartReplies({
      text: inputText,
      mode,
      language: req.body?.language || "en",
      consentConfirmed: req.body?.consent_confirmed === true,
    });

    const latencyMs = Date.now() - start;
    if (result.status !== 200) {
      await recordUsage({
        userId: req.user.id,
        capability,
        provider: getAiProvider().name,
        mode: "rule_based",
        status: result.telemetryStatus || (result.code === "consent_required" ? "consent_required" : "unsupported"),
        latencyMs,
        inputChars: inputText.length,
      });
      return res.status(result.status).json({ code: result.code, error: result.error });
    }

    await recordUsage({
      userId: req.user.id,
      capability,
      provider: result.provider,
      mode: result.mode,
      status: result.telemetryStatus || "ok",
      latencyMs,
      inputChars: inputText.length,
      outputChars: (result.data.suggestions || []).join(" ").length,
      estimatedCostUsd: result.estimatedCostUsd || 0,
    });

    res.status(200).json(result.data);
  } catch (err) {
    logger.error("ai smart-replies error", err);
    await recordUsage({ userId: req.user.id, capability, provider: getAiProvider().name, mode: "rule_based", status: "error", latencyMs: Date.now() - start });
    res.status(500).json({ error: "Could not generate suggestions right now." });
  }
});

// Route: User-initiated message translation (explicit consent required; never mutates stored messages)
router.post("/translate", aiLimiter, authenticateToken, requireEligible, async (req, res) => {
  const start = Date.now();
  const flags = getFeatureFlags();
  if (!flags.translation) {
    await recordUsage({ userId: req.user.id, capability: "translate", provider: getAiProvider().name, mode: "local_phrasebook", status: "disabled", latencyMs: Date.now() - start });
    return res.status(503).json({ code: "feature_disabled", error: "Message translation is currently disabled." });
  }

  try {
    const quota = await checkUserQuota(req.user.id, "translate");
    if (!quota.allowed) {
      await recordUsage({ userId: req.user.id, capability: "translate", provider: getAiProvider().name, mode: "local_phrasebook", status: "quota_exceeded", latencyMs: Date.now() - start });
      return res.status(429).json({ code: quota.code, error: quota.error });
    }

    const inputText = typeof req.body?.text === "string" ? req.body.text : "";
    const result = await translateMessage({
      text: inputText,
      targetLanguage: req.body?.target_language,
      consentConfirmed: req.body?.consent_confirmed === true,
    });

    const latencyMs = Date.now() - start;
    if (result.status !== 200) {
      await recordUsage({
        userId: req.user.id,
        capability: "translate",
        provider: getAiProvider().name,
        mode: "local_phrasebook",
        status: result.telemetryStatus || (result.code === "consent_required" ? "consent_required" : "unsupported"),
        latencyMs,
        inputChars: inputText.length,
      });
      return res.status(result.status).json({
        code: result.code,
        error: result.error,
        ...(result.supported_languages ? { supported_languages: result.supported_languages } : {}),
      });
    }

    await recordUsage({
      userId: req.user.id,
      capability: "translate",
      provider: result.provider,
      mode: result.mode,
      status: "ok",
      latencyMs,
      inputChars: inputText.length,
      outputChars: (result.data.translated_text || "").length,
      estimatedCostUsd: result.estimatedCostUsd || 0,
    });

    res.status(200).json(result.data);
  } catch (err) {
    logger.error("ai translate error", err);
    await recordUsage({ userId: req.user.id, capability: "translate", provider: getAiProvider().name, mode: "local_phrasebook", status: "error", latencyMs: Date.now() - start });
    res.status(500).json({ error: "Could not translate that message right now." });
  }
});

// Route: Profile writing assistant (bio drafting, grammar, completeness, interest suggestions)
// Session-authenticated so members in onboarding OR edit-profile can use it; never auto-publishes.
router.post("/profile-assist", aiLimiter, authenticateToken, async (req, res) => {
  const start = Date.now();
  const flags = getFeatureFlags();
  if (!flags.profile_assistant) {
    await recordUsage({ userId: req.user.id, capability: "profile_assist", provider: getAiProvider().name, mode: "rule_based", status: "disabled", latencyMs: Date.now() - start });
    return res.status(503).json({ code: "feature_disabled", error: "Profile writing assistant is currently disabled." });
  }

  try {
    const quota = await checkUserQuota(req.user.id, "profile_assist");
    if (!quota.allowed) {
      await recordUsage({ userId: req.user.id, capability: "profile_assist", provider: getAiProvider().name, mode: "rule_based", status: "quota_exceeded", latencyMs: Date.now() - start });
      return res.status(429).json({ code: quota.code, error: quota.error });
    }

    const row = (
      await db.query(
        "SELECT bio, interests, languages, city, relationship_intention, photos FROM profiles WHERE id = $1",
        [req.user.id]
      )
    ).rows[0] || {};

    const mergedProfile = {
      bio: typeof req.body?.bio === "string" ? req.body.bio : row.bio || "",
      interests: Array.isArray(req.body?.interests) ? req.body.interests : row.interests || [],
      languages: Array.isArray(req.body?.languages) ? req.body.languages : row.languages || [],
      city: typeof req.body?.city === "string" ? req.body.city : row.city || "",
      relationship_intention:
        typeof req.body?.relationship_intention === "string"
          ? req.body.relationship_intention
          : row.relationship_intention || "",
      photos_count:
        typeof req.body?.photos_count === "number"
          ? req.body.photos_count
          : Array.isArray(row.photos)
          ? row.photos.length
          : 0,
    };

    const result = await assistProfileWriting({
      action: typeof req.body?.action === "string" ? req.body.action.trim().toLowerCase() : "draft_bio",
      profile: mergedProfile,
      tone: req.body?.tone || "warm",
    });

    const latencyMs = Date.now() - start;
    if (result.status !== 200) {
      await recordUsage({
        userId: req.user.id,
        capability: "profile_assist",
        provider: getAiProvider().name,
        mode: "rule_based",
        status: result.telemetryStatus || "unsupported",
        latencyMs,
        inputChars: (mergedProfile.bio || "").length,
      });
      return res.status(result.status).json({ code: result.code, error: result.error });
    }

    await recordUsage({
      userId: req.user.id,
      capability: "profile_assist",
      provider: result.provider,
      mode: result.mode,
      status: result.telemetryStatus || "ok",
      latencyMs,
      inputChars: (mergedProfile.bio || "").length,
      outputChars: (result.data.suggestions || []).join(" ").length,
      estimatedCostUsd: result.estimatedCostUsd || 0,
    });

    res.status(200).json(result.data);
  } catch (err) {
    logger.error("ai profile-assist error", err);
    await recordUsage({ userId: req.user.id, capability: "profile_assist", provider: getAiProvider().name, mode: "rule_based", status: "error", latencyMs: Date.now() - start });
    res.status(500).json({ error: "Could not run profile assistant right now." });
  }
});

// Route: Deterministic photo quality check (format, resolution, blur/detail, duplicate detection).
// Mounted before global express.json({ limit: "100kb" }) to accept base64 images up to 8 MB.
photoQualityRouter.post("/", photoCheckLimiter, authenticateToken, requireAdult, express.json({ limit: "8mb" }), async (req, res) => {
  const start = Date.now();
  const flags = getFeatureFlags();
  if (!flags.photo_quality) {
    await recordUsage({ userId: req.user.id, capability: "photo_quality", provider: "deterministic-v1", mode: "deterministic", status: "disabled", latencyMs: Date.now() - start });
    return res.status(503).json({ code: "feature_disabled", error: "Photo quality checks are currently disabled." });
  }

  const raw = typeof req.body?.data === "string" ? req.body.data : "";
  const base64 = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
  if (!base64) {
    return res.status(400).json({ code: "image_required", error: "data (base64 image) is required." });
  }

  try {
    const buffer = Buffer.from(base64, "base64");
    const existing = await db.query(
      "SELECT sha256 FROM images WHERE owner_id = $1 AND sha256 IS NOT NULL",
      [req.user.id]
    );
    const existingHashes = new Set(existing.rows.map((r) => r.sha256));
    const analysis = analyzePhotoBuffer(buffer, { existingHashes });

    await recordUsage({
      userId: req.user.id,
      capability: "photo_quality",
      provider: "deterministic-v1",
      mode: "deterministic",
      status: "ok",
      latencyMs: Date.now() - start,
      inputChars: base64.length,
      outputChars: 0,
      estimatedCostUsd: 0,
    });

    res.status(200).json(analysis);
  } catch (err) {
    logger.error("ai photo-quality error", err);
    await recordUsage({ userId: req.user.id, capability: "photo_quality", provider: "deterministic-v1", mode: "deterministic", status: "error", latencyMs: Date.now() - start });
    res.status(500).json({ error: "Could not inspect photo quality." });
  }
});

module.exports = { router, photoQualityRouter };
