// Account lifecycle, privacy settings, policy consent versioning, verification status,
// and member data export. Mounted at /api/account.
//
// All endpoints require a valid session (`authenticateToken`). Mutating and export
// endpoints block live demo accounts so demo personas remain isolated and read-only.

const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const session = require("./session");
const eligibility = require("./eligibility");
const { POLICY_VERSIONS } = require("./policies");
const { disconnectUser } = require("./realtime");
const { summarizeVerification } = require("./verification");

const router = express.Router();

const DEFAULT_PRIVACY_SETTINGS = Object.freeze({
  show_online_status: true,
  show_city: true,
  discoverable: true,
  read_receipts: true,
  recommendation_personalization: true,
  stories_matches_only: false,
  allow_calls: true,
  call_relay_only: false,
});

const PRIVACY_KEYS = Object.keys(DEFAULT_PRIVACY_SETTINGS);

const DEFAULT_DELETION_GRACE_DAYS = Math.max(
  1,
  Math.min(90, parseInt(process.env.ACCOUNT_DELETION_GRACE_DAYS, 10) || 14)
);

function normalizePrivacySettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of PRIVACY_KEYS) {
    out[key] = typeof src[key] === "boolean" ? src[key] : DEFAULT_PRIVACY_SETTINGS[key];
  }
  return out;
}

function validatePrivacyPatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Send a JSON object of privacy settings." };
  }
  const patch = {};
  for (const [key, value] of Object.entries(body)) {
    if (!PRIVACY_KEYS.includes(key)) {
      return { error: `Unknown privacy setting: ${key}` };
    }
    if (typeof value !== "boolean") {
      return { error: `${key} must be true or false` };
    }
    patch[key] = value;
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Provide at least one privacy setting to update." };
  }
  return { patch };
}

function recordLifecycleEvent(query, userId, action, metadata = {}) {
  return query(
    "INSERT INTO account_lifecycle_events (user_id, action, metadata) VALUES ($1, $2, $3::jsonb)",
    [userId, action, JSON.stringify(metadata)]
  );
}

async function getConsentStatus(query, userId) {
  const rows = (
    await query(
      `SELECT DISTINCT ON (kind) kind, version, accepted_at
       FROM privacy_consents
       WHERE user_id = $1 AND kind IN ('terms', 'privacy')
       ORDER BY kind, accepted_at DESC`,
      [userId]
    )
  ).rows;
  const accepted = { terms: null, privacy: null };
  for (const r of rows) {
    accepted[r.kind] = { version: r.version, accepted_at: r.accepted_at };
  }
  const needsReacceptance =
    accepted.terms?.version !== POLICY_VERSIONS.terms ||
    accepted.privacy?.version !== POLICY_VERSIONS.privacy;
  return {
    required: POLICY_VERSIONS,
    accepted,
    needs_reacceptance: needsReacceptance,
  };
}

const exportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: parseInt(process.env.EXPORT_RATE_LIMIT, 10) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many export requests. Please try again later.", code: "rate_limited" },
});

const lifecycleLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: parseInt(process.env.LIFECYCLE_RATE_LIMIT, 10) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many account requests. Please try again later.", code: "rate_limited" },
});

const rejectDemo = (req, res, next) => {
  if (req.account?.is_demo) {
    return res.status(403).json({ error: "Demo accounts cannot change account lifecycle or privacy settings.", code: "demo_forbidden" });
  }
  next();
};

// GET /api/account/status — member's own standing, lifecycle state, verification & consents
router.get("/status", session.authenticateToken, async (req, res) => {
  try {
    const row = (await db.query("SELECT * FROM profiles WHERE id = $1", [req.user.id])).rows[0];
    if (!row) return res.status(404).json({ error: "Account not found" });
    const consents = await getConsentStatus(db.query, req.user.id);
    const verdict = eligibility.evaluate({
      ...row,
      policy_reacceptance_required: req.account?.policy_reacceptance_required,
    });
    res.set("Cache-Control", "no-store").json({
      status: eligibility.effectiveStatus(row),
      deactivated: Boolean(row.deactivated_at),
      deactivated_at: row.deactivated_at ?? null,
      deletion_requested_at: row.deletion_requested_at ?? null,
      deletion_scheduled_for: row.deletion_scheduled_for ?? null,
      eligibility: { eligible: verdict.eligible, reasons: verdict.reasons },
      verification: summarizeVerification(row),
      privacy_settings: normalizePrivacySettings(row.privacy_settings),
      consents,
    });
  } catch (err) {
    logger.error("account status failed", err);
    res.status(500).json({ error: "Could not load account status." });
  }
});

// GET /api/account/verification — non-conflated verification channels
router.get("/verification", session.authenticateToken, async (req, res) => {
  try {
    const row = (
      await db.query(
        `SELECT email_verified_at, identity_verification_status, age_assurance_status,
                identity_verified_at, age_assured_at
         FROM profiles WHERE id = $1`,
        [req.user.id]
      )
    ).rows[0];
    if (!row) return res.status(404).json({ error: "Account not found" });
    const attempts = (
      await db.query(
        `SELECT id, kind, provider, status, failure_reason, created_at, updated_at
         FROM verification_attempts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`,
        [req.user.id]
      )
    ).rows;
    res.set("Cache-Control", "no-store").json({
      ...summarizeVerification(row),
      recent_attempts: attempts,
    });
  } catch (err) {
    logger.error("account verification read failed", err);
    res.status(500).json({ error: "Could not load verification status." });
  }
});

// GET /api/account/privacy
router.get("/privacy", session.authenticateToken, async (req, res) => {
  try {
    const row = (await db.query("SELECT privacy_settings FROM profiles WHERE id = $1", [req.user.id])).rows[0];
    if (!row) return res.status(404).json({ error: "Account not found" });
    res.set("Cache-Control", "no-store").json({ privacy_settings: normalizePrivacySettings(row.privacy_settings) });
  } catch (err) {
    logger.error("privacy read failed", err);
    res.status(500).json({ error: "Could not load privacy settings." });
  }
});

// PATCH /api/account/privacy
router.patch("/privacy", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  const { patch, error } = validatePrivacyPatch(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const updated = await db.withTransaction(async (q) => {
      const current = (await q("SELECT privacy_settings FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id])).rows[0];
      if (!current) return null;
      const merged = { ...normalizePrivacySettings(current.privacy_settings), ...patch };
      await q("UPDATE profiles SET privacy_settings = $2::jsonb WHERE id = $1", [req.user.id, JSON.stringify(merged)]);
      if (patch.show_online_status === false) {
        await q("UPDATE profiles SET is_online = false WHERE id = $1", [req.user.id]);
      }
      await recordLifecycleEvent(q, req.user.id, "privacy_updated", { keys: Object.keys(patch) });
      return merged;
    });
    if (!updated) return res.status(404).json({ error: "Account not found" });
    res.set("Cache-Control", "no-store").json({ privacy_settings: updated });
  } catch (err) {
    logger.error("privacy update failed", err);
    res.status(500).json({ error: "Could not update privacy settings." });
  }
});

// GET /api/account/consents
router.get("/consents", session.authenticateToken, async (req, res) => {
  try {
    const consents = await getConsentStatus(db.query, req.user.id);
    res.set("Cache-Control", "no-store").json(consents);
  } catch (err) {
    logger.error("consents read failed", err);
    res.status(500).json({ error: "Could not load policy consent status." });
  }
});

// POST /api/account/consents — accept current policy versions (supports policy re-acceptance)
router.post("/consents", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  const terms = req.body?.terms;
  const privacy = req.body?.privacy;
  if (terms !== POLICY_VERSIONS.terms || privacy !== POLICY_VERSIONS.privacy) {
    return res.status(400).json({
      error: "Please accept the current Terms of Service and Privacy Policy versions.",
      code: "consent_required",
      policies: POLICY_VERSIONS,
    });
  }
  try {
    await db.withTransaction(async (q) => {
      for (const kind of ["terms", "privacy"]) {
        await q(
          `INSERT INTO privacy_consents (id, user_id, kind, version)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, kind, version) DO NOTHING`,
          [crypto.randomUUID(), req.user.id, kind, POLICY_VERSIONS[kind]]
        );
      }
      await recordLifecycleEvent(q, req.user.id, "policies_accepted", POLICY_VERSIONS);
    });
    const consents = await getConsentStatus(db.query, req.user.id);
    res.status(200).json(consents);
  } catch (err) {
    logger.error("consents accept failed", err);
    res.status(500).json({ error: "Could not record policy acceptance." });
  }
});

// POST /api/account/deactivate — pauses visibility, bumps token_version, disconnects sockets
router.post("/deactivate", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const row = (
        await q("SELECT status, deactivated_at FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id])
      ).rows[0];
      if (!row) return { status: 404, data: { error: "Account not found" } };
      if (row.status === "pending_deletion") {
        return { status: 409, data: { error: "Account is already scheduled for deletion.", code: "account_closing" } };
      }
      const updated = (
        await q(
          `UPDATE profiles
           SET deactivated_at = COALESCE(deactivated_at, NOW()),
               is_online = false,
               token_version = token_version + 1
           WHERE id = $1 RETURNING deactivated_at`,
          [req.user.id]
        )
      ).rows[0];
      await recordLifecycleEvent(q, req.user.id, "deactivated");
      return { status: 200, data: { ok: true, deactivated: true, deactivated_at: updated.deactivated_at } };
    });
    if (result.status === 200) {
      await require("./calls/service").terminateActiveCallsForUser(req.app.get("socketio"), req.user.id, "account_deactivated").catch(() => {});
      disconnectUser(req.app.get("socketio"), req.user.id);
      session.clearSessionCookie(res);
    }
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.error("account deactivate failed", err);
    res.status(500).json({ error: "Could not deactivate your account." });
  }
});

// POST /api/account/reactivate — clears deactivation pause for an active account
router.post("/reactivate", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const row = (
        await q("SELECT status, deactivated_at FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id])
      ).rows[0];
      if (!row) return { status: 404, data: { error: "Account not found" } };
      if (row.status !== "active") {
        return { status: 409, data: { error: "Account cannot be reactivated in its current state.", code: "status_conflict" } };
      }
      await q("UPDATE profiles SET deactivated_at = NULL WHERE id = $1", [req.user.id]);
      if (row.deactivated_at) await recordLifecycleEvent(q, req.user.id, "reactivated");
      return { status: 200, data: { ok: true, deactivated: false } };
    });
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.error("account reactivate failed", err);
    res.status(500).json({ error: "Could not reactivate your account." });
  }
});

// POST /api/account/delete-request — schedules deletion with grace period, revokes sessions & sockets
router.post("/delete-request", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : null;
  if (!password) {
    return res.status(400).json({ error: "Enter your current password to confirm account deletion.", code: "password_required" });
  }
  try {
    const result = await db.withTransaction(async (q) => {
      const row = (await q("SELECT id, password, status FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id])).rows[0];
      if (!row) return { status: 404, data: { error: "Account not found" } };
      const valid = await bcrypt.compare(password.slice(0, 1024), row.password || "");
      if (!valid) {
        return { status: 403, data: { error: "Password is incorrect.", code: "invalid_credentials" } };
      }
      const scheduledFor = new Date(Date.now() + DEFAULT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
      const updated = (
        await q(
          `UPDATE profiles
           SET status = 'pending_deletion',
               status_changed_at = NOW(),
               deletion_requested_at = COALESCE(deletion_requested_at, NOW()),
               deletion_scheduled_for = COALESCE(deletion_scheduled_for, $2),
               is_online = false,
               token_version = token_version + 1
           WHERE id = $1 RETURNING deletion_requested_at, deletion_scheduled_for`,
          [req.user.id, scheduledFor]
        )
      ).rows[0];
      await recordLifecycleEvent(q, req.user.id, "deletion_requested", {
        scheduled_for: updated.deletion_scheduled_for,
        has_reason: Boolean(reason),
      });
      return {
        status: 200,
        data: {
          ok: true,
          status: "pending_deletion",
          deletion_requested_at: updated.deletion_requested_at,
          deletion_scheduled_for: updated.deletion_scheduled_for,
        },
      };
    });
    if (result.status === 200) {
      await require("./calls/service").terminateActiveCallsForUser(req.app.get("socketio"), req.user.id, "account_closing").catch(() => {});
      disconnectUser(req.app.get("socketio"), req.user.id);
      session.clearSessionCookie(res);
    }
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.error("account delete-request failed", err);
    res.status(500).json({ error: "Could not schedule account deletion." });
  }
});

// POST /api/account/delete-cancel — cancels pending deletion prior to scheduled purge
router.post("/delete-cancel", session.authenticateToken, rejectDemo, lifecycleLimiter, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const row = (
        await q("SELECT status, deletion_scheduled_for FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id])
      ).rows[0];
      if (!row) return { status: 404, data: { error: "Account not found" } };
      if (row.status !== "pending_deletion") {
        return { status: 409, data: { error: "Account is not pending deletion.", code: "status_conflict" } };
      }
      if (row.deletion_scheduled_for && new Date(row.deletion_scheduled_for) <= new Date()) {
        return { status: 409, data: { error: "The deletion grace window has expired.", code: "grace_expired" } };
      }
      await q(
        `UPDATE profiles
         SET status = 'active',
             status_changed_at = NOW(),
             deletion_requested_at = NULL,
             deletion_scheduled_for = NULL
         WHERE id = $1`,
        [req.user.id]
      );
      await recordLifecycleEvent(q, req.user.id, "deletion_cancelled");
      return { status: 200, data: { ok: true, status: "active" } };
    });
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.error("account delete-cancel failed", err);
    res.status(500).json({ error: "Could not cancel account deletion." });
  }
});

// GET /api/account/export — returns member's own structured data archive (never leaks other members' PII)
router.get("/export", session.authenticateToken, rejectDemo, exportLimiter, async (req, res) => {
  try {
    const userId = req.user.id;
    const profileRow = (await db.query("SELECT * FROM profiles WHERE id = $1", [userId])).rows[0];
    if (!profileRow) return res.status(404).json({ error: "Account not found" });

    // Strip internal secrets & raw coordinates from export
    // eslint-disable-next-line no-unused-vars
    const { password, token_version, lat, lng, demo_room_id, demo_persona, ...safeProfile } = profileRow;

    const [prefs, consents, matches, sentMessages, swipesSent, ownedImages, privatePhotos, keyMeta, lifecycleEvents, recEvents, voiceNotes] =
      await Promise.all([
        db.query("SELECT min_age, max_age, city, language, relationship_intention, updated_at FROM user_preferences WHERE user_id = $1", [userId]),
        db.query("SELECT kind, version, accepted_at FROM privacy_consents WHERE user_id = $1 ORDER BY accepted_at DESC", [userId]),
        db.query(
          `SELECT id AS match_id, created_at, ended_at
           FROM matches WHERE user_a = $1 OR user_b = $1 ORDER BY created_at DESC`,
          [userId]
        ),
        db.query(
          `SELECT id, match_id, CASE WHEN is_voice THEN 'voice' ELSE kind END AS kind, encrypted, body, created_at, expires_at
           FROM messages WHERE sender_id = $1 ORDER BY id ASC LIMIT 5000`,
          [userId]
        ),
        db.query("SELECT direction, created_at FROM swipes WHERE swiper_id = $1 ORDER BY created_at DESC LIMIT 5000", [userId]),
        db.query("SELECT id, content_type, bytes, created_at FROM images WHERE owner_id = $1 ORDER BY created_at DESC", [userId]),
        db.query("SELECT id, content_type, bytes, created_at, deleted_at FROM private_photos WHERE owner_id = $1 ORDER BY created_at DESC", [userId]),
        db.query("SELECT public_key, created_at FROM encryption_keys WHERE user_id = $1 ORDER BY id ASC", [userId]),
        db.query("SELECT action, metadata, created_at FROM account_lifecycle_events WHERE user_id = $1 ORDER BY id DESC LIMIT 500", [userId]),
        db.query(
          `SELECT event_type, recommendation_version, rank_position, compatibility_score, data_source, created_at
           FROM recommendation_events WHERE actor_id = $1 ORDER BY created_at DESC LIMIT 5000`,
          [userId]
        ),
        db.query(
          "SELECT id, duration_ms, codec, bytes, created_at, expires_at FROM encrypted_voice_notes WHERE owner_id = $1 ORDER BY created_at DESC",
          [userId]
        ),
      ]);

    await recordLifecycleEvent(db.query, userId, "data_exported");

    res.set({
      "Cache-Control": "no-store",
      "Content-Disposition": 'attachment; filename="dateza-account-export.json"',
    });
    res.status(200).json({
      exported_at: new Date().toISOString(),
      schema_version: "1",
      profile: {
        ...safeProfile,
        privacy_settings: normalizePrivacySettings(profileRow.privacy_settings),
        verification: summarizeVerification(profileRow),
      },
      preferences: prefs.rows[0] ?? null,
      consents: consents.rows,
      matches: matches.rows,
      sent_messages: sentMessages.rows,
      swipes_sent: swipesSent.rows,
      uploaded_profile_images: ownedImages.rows,
      private_photos: privatePhotos.rows,
      encryption_public_keys: keyMeta.rows,
      lifecycle_events: lifecycleEvents.rows,
      recommendation_events: recEvents.rows,
      encrypted_voice_notes: voiceNotes.rows,
      notes: {
        encrypted_messages: "End-to-end encrypted message bodies remain ciphertext; the server cannot decrypt them.",
        other_members: "Other members' personal details are excluded to protect their privacy.",
      },
    });
  } catch (err) {
    logger.error("account export failed", err);
    res.status(500).json({ error: "Could not export your account data." });
  }
});

/**
 * Finalizes accounts whose `pending_deletion` grace window has elapsed.
 * Deletes PII, uploaded profile images, swipes, matches, ephemeral media, encryption keys/backups,
 * auth codes, and preferences; soft-deletes reported private photos until open reports close;
 * retains anonymized safety reports, consent records, and staff audit events.
 */
async function purgeExpiredDeletions(io = null, now = new Date()) {
  const due = (
    await db.query(
      `SELECT id FROM profiles
       WHERE status = 'pending_deletion' AND deletion_scheduled_for IS NOT NULL AND deletion_scheduled_for <= $1`,
      [now]
    )
  ).rows;
  let purged = 0;
  for (const { id } of due) {
    const done = await db.withTransaction(async (q) => {
      const locked = (
        await q(
          `SELECT id FROM profiles
           WHERE id = $1 AND status = 'pending_deletion' AND deletion_scheduled_for <= $2 FOR UPDATE`,
          [id, now]
        )
      ).rows[0];
      if (!locked) return false;

      // Preserve reported private photos until open reports are reviewed; hard-delete all others
      await q(
        `UPDATE private_photos f SET deleted_at = COALESCE(deleted_at, NOW())
         WHERE f.owner_id = $1 AND EXISTS (
           SELECT 1 FROM user_reports r WHERE r.private_photo_id = f.id AND r.reviewed_at IS NULL
         )`,
        [id]
      );
      await q("DELETE FROM private_photos WHERE owner_id = $1 AND deleted_at IS NULL", [id]);
      await q("DELETE FROM private_photo_shares WHERE owner_id = $1", [id]);
      await q("DELETE FROM images WHERE owner_id = $1", [id]);
      await q("DELETE FROM ephemeral_media WHERE owner_id = $1", [id]);
      await q("DELETE FROM encrypted_voice_notes WHERE owner_id = $1", [id]);
      await q("DELETE FROM swipes WHERE swiper_id = $1 OR swipee_id = $1", [id]);
      await q("DELETE FROM matches WHERE user_a = $1 OR user_b = $1", [id]);
      await q("DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1", [id]);
      await q("DELETE FROM user_preferences WHERE user_id = $1", [id]);
      await q("DELETE FROM auth_codes WHERE user_id = $1", [id]);
      await q("DELETE FROM oauth_exchange_codes WHERE user_id = $1", [id]);
      await q("DELETE FROM encryption_keys WHERE user_id = $1", [id]);
      await q("DELETE FROM encryption_backups WHERE user_id = $1", [id]);
      await q("DELETE FROM recommendation_events WHERE actor_id = $1 OR candidate_id = $1", [id]);

      const scrubbedEmail = `deleted-${crypto.randomUUID()}@deleted.dateza.invalid`;
      const scrubbedPassword = crypto.randomBytes(32).toString("hex");
      await q(
        `UPDATE profiles
         SET status = 'deleted',
             status_changed_at = NOW(),
             email = $2,
             password = $3,
             name = 'Deleted account',
             birthdate = NULL,
             gender = NULL,
             looking_for = NULL,
             bio = NULL,
             height_cm = NULL,
             interests = '{}',
             photos = '{}',
             lat = NULL,
             lng = NULL,
             city = NULL,
             languages = '{}',
             relationship_intention = NULL,
             is_online = false,
             deactivated_at = NULL,
             token_version = token_version + 1
         WHERE id = $1`,
        [id, scrubbedEmail, scrubbedPassword]
      );
      await recordLifecycleEvent(q, id, "account_purged");
      return true;
    });
    if (done) {
      disconnectUser(io, id);
      purged++;
    }
  }
  return purged;
}

module.exports = {
  router,
  DEFAULT_PRIVACY_SETTINGS,
  normalizePrivacySettings,
  validatePrivacyPatch,
  getConsentStatus,
  purgeExpiredDeletions,
};
