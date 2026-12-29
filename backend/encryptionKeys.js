// Public keys and locked key backups for end-to-end encrypted messages. Mounted at /api/keys.
//
// Private keys and recovery codes never reach this server. See messageEnvelope.js and
// docs/superpowers/specs/2026-12-28-end-to-end-encryption-design.md.

const crypto = require("node:crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { requireEligible } = require("./eligibility");
const { emitToUsers } = require("./realtime");
const { activeMatch } = require("./memberSafety");
const { PUBLIC_KEY, envelopeKeys } = require("./messageEnvelope");

const router = express.Router();
const member = [authenticateToken, requireEligible];
const saveLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: parseInt(process.env.KEY_RATE_LIMIT, 10) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many encryption changes. Please try again later." },
});

/** SQL: every public key of member `id`, oldest first. The last one is current. */
const publicKeysSql = (id) => `ARRAY(SELECT k.public_key FROM encryption_keys k WHERE k.user_id = ${id} ORDER BY k.id)`;

async function currentKey(query, userId) {
  const found = await query("SELECT public_key FROM encryption_keys WHERE user_id = $1 ORDER BY id DESC LIMIT 1", [userId]);
  return found.rows[0]?.public_key ?? null;
}

/**
 * Decides whether this text may be stored. Returns null when it may, or the refusal to send.
 * Plain text is refused as soon as either person uses encryption, so it can never be switched off quietly.
 */
async function refuseContent(query, { text, encrypted, senderId, recipientId }) {
  const senderKey = await currentKey(query, senderId);
  const recipientKey = await currentKey(query, recipientId);
  if (!encrypted) {
    if (!senderKey && !recipientKey) return null;
    return { status: 400, data: { error: "Messages are now end-to-end encrypted. Update Dateza to send one.", code: "encryption_required" } };
  }
  const used = envelopeKeys(text);
  if (!used) return { status: 400, data: { error: "This message was not encrypted correctly." } };
  if (used.senderKey !== senderKey || used.recipientKey !== recipientKey) {
    return { status: 409, data: { error: "An encryption key has changed. Try again.", code: "key_changed" } };
  }
  return null;
}

const backupHash = (value) => (typeof value === "string" ? crypto.createHash("sha256").update(value).digest("hex") : null);

router.get("/me", member, async (req, res) => {
  try {
    const row = (await db.query(
      `SELECT ${publicKeysSql("$1")} AS public_keys, (SELECT backup FROM encryption_backups WHERE user_id = $1) AS backup`,
      [req.user.id]
    )).rows[0];
    const hash = backupHash(row.backup);
    if (hash) res.set("X-Backup-Hash", hash);
    res.set("Cache-Control", "no-store").json(row);
  } catch (err) {
    logger.error("encryption keys: read failed", err);
    res.status(500).json({ error: "Could not load your encryption keys." });
  }
});

// Saves the backup and, if the key is new, makes it current. `replaces` must name the key being replaced (null for the
// first), so two devices setting up at once cannot overwrite each other. When updating an existing key's backup,
// callers may also pass `previous_backup_hash` for optimistic concurrency protection.
router.put("/me", saveLimiter, member, async (req, res) => {
  const { public_key: publicKey, backup, replaces = null, previous_backup_hash: prevHash } = req.body ?? {};
  if (typeof publicKey !== "string" || !PUBLIC_KEY.test(publicKey) ||
      typeof backup !== "string" || !/^[A-Za-z0-9_-]{1,20000}$/.test(backup)) {
    return res.status(400).json({ error: "Invalid encryption key." });
  }
  if (prevHash !== undefined && prevHash !== null && (typeof prevHash !== "string" || !/^[0-9a-f]{64}$/.test(prevHash))) {
    return res.status(400).json({ error: "Invalid backup hash." });
  }
  try {
    const result = await db.withTransaction(async (q) => {
      await q("SELECT id FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id]);
      const current = await currentKey(q, req.user.id);
      const isNew = current !== publicKey;
      if (isNew) {
        if (current !== replaces) return null;
        const added = await q("INSERT INTO encryption_keys (user_id, public_key) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.user.id, publicKey]);
        if (!added.rowCount) return null; // an older key cannot become current again
      } else if (prevHash !== undefined) {
        const stored = (await q("SELECT backup FROM encryption_backups WHERE user_id = $1", [req.user.id])).rows[0]?.backup ?? null;
        if (backupHash(stored) !== prevHash) return null;
      }
      await q(`INSERT INTO encryption_backups (user_id, backup) VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET backup = EXCLUDED.backup, updated_at = now()`, [req.user.id, backup]);
      return { isNew };
    });
    if (!result) return res.status(409).json({ error: "Your encryption key was changed on another device.", code: "key_conflict" });
    if (result.isNew) await announceKey(req.app.get("socketio"), req.user.id);
    res.sendStatus(204);
  } catch (err) {
    logger.error("encryption keys: save failed", err);
    res.status(500).json({ error: "Could not save your encryption keys." });
  }
});

// Tells the member's other devices and their matches to ask again. The key is already saved, so failing here is not an error.
async function announceKey(io, userId) {
  try {
    const partners = await db.query(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS id FROM matches m WHERE (user_a = $1 OR user_b = $1) AND ${activeMatch("m")}`,
      [userId]
    );
    emitToUsers(io, [userId, ...partners.rows.map((row) => row.id)], "encryption_key_changed", { user_id: userId });
  } catch (err) {
    logger.error("encryption keys: announcing a change failed", err);
  }
}

module.exports = { router, publicKeysSql, refuseContent };
