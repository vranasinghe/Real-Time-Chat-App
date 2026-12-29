// Encrypted voice note storage and retrieval (UPG-05). Mounted at /api/voice.
//
// Security & privacy invariants:
//   - Only ciphertext blobs (`application/octet-stream`) encrypted on the sender's device
//     are accepted. Known plaintext audio containers/magic bytes are rejected immediately.
//   - Active conversation membership (`findMatch` + eligible partner) is enforced on BOTH
//     upload and download; blocked or unmatched members receive 403/404 immediately.
//   - Attachment keys never touch this endpoint; they travel inside the E2EE message envelope.

const express = require("express");
const crypto = require("node:crypto");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const eligibility = require("./eligibility");
const { requireEligible } = eligibility;
const { activeMatch, findMatch } = require("./memberSafety");
const { emitToMatch } = require("./realtime");
const objectStorage = require("./infra/objectStorage");

const router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENCRYPTED_MEDIA = "application/octet-stream";
const ENCRYPTION_OVERHEAD_BYTES = 48; // 32-byte commitment + 16-byte Poly1305 auth tag
const MAX_VOICE_PLAINTEXT_BYTES = 3 * 1024 * 1024; // 3 MB
const MAX_VOICE_ENCRYPTED_BYTES = MAX_VOICE_PLAINTEXT_BYTES + ENCRYPTION_OVERHEAD_BYTES;
const MIN_VOICE_DURATION_MS = 500;
const MAX_VOICE_DURATION_MS = 120000; // 2 minutes
const ALLOWED_CODECS = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/m4a",
  "audio/aac",
  "audio/mpeg",
]);

function getRetentionHours() {
  const hrs = parseInt(process.env.VOICE_NOTE_RETENTION_HOURS, 10);
  return Number.isInteger(hrs) && hrs >= 1 && hrs <= 720 ? hrs : 168; // default 7 days
}

/**
 * Defense-in-depth check: detects common unencrypted audio container magic bytes so
 * plaintext audio is rejected even if a buggy client mislabels Content-Type.
 */
function looksLikePlaintextAudio(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  // WAV / RIFF
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") return true;
  // Ogg container
  if (buf.toString("ascii", 0, 4) === "OggS") return true;
  // FLAC
  if (buf.toString("ascii", 0, 4) === "fLaC") return true;
  // MP3 with ID3 tag or MPEG frame sync
  if (buf.toString("ascii", 0, 3) === "ID3") return true;
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  // WebM / Matroska EBML header
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
  // MP4 / M4A ftyp box
  if (buf.length >= 8 && buf.toString("ascii", 4, 8) === "ftyp") return true;
  return false;
}

function normalizeCodec(raw) {
  if (typeof raw !== "string") return null;
  const base = raw.split(";")[0].trim().toLowerCase();
  return ALLOWED_CODECS.has(base) ? base : null;
}

const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.VOICE_UPLOAD_RATE_LIMIT, 10) || 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many voice uploads. Please try again shortly." },
});

const readLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: parseInt(process.env.VOICE_READ_RATE_LIMIT, 10) || 240,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many voice download requests. Please try again shortly." },
});

const checkVoiceSizeHeader = (req, res, next) => {
  const len = Number(req.headers["content-length"]);
  if (Number.isFinite(len) && len > MAX_VOICE_ENCRYPTED_BYTES) {
    return res.status(413).json({ code: "voice_too_large", error: "Voice notes must be 3 MB or smaller." });
  }
  next();
};

// POST /api/voice?matchId=...&durationMs=...&codec=audio/webm
// Uploads client-encrypted voice note bytes (application/octet-stream only).
router.post(
  "/",
  uploadLimiter,
  authenticateToken,
  requireEligible,
  checkVoiceSizeHeader,
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const matchId = typeof req.query.matchId === "string" ? req.query.matchId.trim() : "";
    const durationMs = Number(req.query.durationMs);
    const codec = normalizeCodec(req.query.codec);
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();

    if (!matchId || matchId.length > 255) {
      return res.status(400).json({ error: "matchId is required." });
    }
    if (contentType !== ENCRYPTED_MEDIA) {
      return res.status(400).json({ code: "encryption_required", error: "Voice notes must be uploaded encrypted as application/octet-stream." });
    }
    if (!codec) {
      return res.status(400).json({ code: "unsupported_codec", error: "Unsupported audio codec." });
    }
    if (!Number.isInteger(durationMs) || durationMs < MIN_VOICE_DURATION_MS || durationMs > MAX_VOICE_DURATION_MS) {
      return res.status(400).json({
        code: "invalid_duration",
        error: `Voice notes must be between ${MIN_VOICE_DURATION_MS / 1000}s and ${MAX_VOICE_DURATION_MS / 1000}s long.`,
      });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length <= ENCRYPTION_OVERHEAD_BYTES) {
      return res.status(400).json({ code: "invalid_encrypted_payload", error: "Encrypted voice payload is empty or invalid." });
    }
    if (req.body.length > MAX_VOICE_ENCRYPTED_BYTES) {
      return res.status(413).json({ code: "voice_too_large", error: "Voice notes must be 3 MB or smaller." });
    }
    if (looksLikePlaintextAudio(req.body)) {
      return res.status(400).json({ code: "plaintext_audio_rejected", error: "Plaintext audio uploads are not permitted. Encrypt audio on device first." });
    }

    try {
      const saved = await db.withTransaction(async (q) => {
        await q("SELECT id FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id]);
        const match = await findMatch(q, matchId, req.user.id, { lock: true });
        if (!match) return { forbidden: true };

        const otherId = match.user_a === req.user.id ? match.user_b : match.user_a;
        const otherOk = await q(`SELECT 1 FROM profiles p WHERE p.id = $1 AND ${eligibility.candidateSql("p")}`, [otherId]);
        if (!otherOk.rows.length) return { forbidden: true };

        const quota = await q(
          "SELECT count(*)::int AS count, COALESCE(SUM(bytes), 0)::bigint AS bytes FROM encrypted_voice_notes WHERE owner_id = $1 AND expires_at > NOW()",
          [req.user.id]
        );
        if (quota.rows[0].count >= 100 || Number(quota.rows[0].bytes) + req.body.length > 150 * 1024 * 1024) {
          return { quotaExceeded: true };
        }

        const noteId = crypto.randomUUID();
        const stored = await objectStorage.putObject(objectStorage.buildObjectKey("voice", noteId), req.body, {
          contentType: ENCRYPTED_MEDIA,
        });
        const expiresAt = new Date(Date.now() + getRetentionHours() * 60 * 60 * 1000);
        const inserted = await q(
          `INSERT INTO encrypted_voice_notes (id, owner_id, match_id, content_type, data, bytes, storage_driver, storage_key, storage_sha256, duration_ms, codec, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id, duration_ms, codec, bytes, created_at, expires_at`,
          [noteId, req.user.id, matchId, ENCRYPTED_MEDIA, stored.inlineBytes, req.body.length, stored.driver, stored.key, stored.sha256, durationMs, codec, expiresAt]
        );
        return { row: inserted.rows[0] };
      });

      if (saved.forbidden) return res.status(403).json({ error: "This conversation is unavailable." });
      if (saved.quotaExceeded) return res.status(429).json({ error: "Voice note storage quota reached. Try again later." });
      res.status(201).json({ ...saved.row, url: `/api/voice/${saved.row.id}` });
    } catch (err) {
      logger.error("voice upload failed", err);
      res.status(500).json({ error: "Could not upload voice note. Try again." });
    }
  }
);

// GET /api/voice/:id — retrieves encrypted voice ciphertext for active match participants only.
router.get("/:id", readLimiter, authenticateToken, requireEligible, async (req, res) => {
  res.set({
    "Cache-Control": "private, no-store, max-age=0",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "X-Content-Type-Options": "nosniff",
  });
  if (!UUID_RE.test(req.params.id)) return res.sendStatus(404);

  try {
    const result = await db.query(
      `SELECT v.id, v.content_type, v.bytes, v.data, v.storage_driver, v.storage_key, v.storage_sha256, v.duration_ms, v.codec
       FROM encrypted_voice_notes v
       WHERE v.id = $1
         AND v.expires_at > NOW()
         AND EXISTS (
           SELECT 1 FROM matches m
           WHERE m.id = v.match_id
             AND (m.user_a = $2 OR m.user_b = $2)
             AND ${activeMatch("m")}
         )`,
      [req.params.id, req.user.id]
    );
    const note = result.rows[0];
    if (!note) return res.sendStatus(404);
    let bytes;
    let servedVia = "proxy";
    try {
      bytes = await objectStorage.readMediaBytes(note);
      if (note.storage_driver !== "postgres" && Buffer.isBuffer(note.data) && note.data.length > 0 && bytes === note.data) {
        servedVia = "fallback_bytea";
      }
    } catch (storageErr) {
      logger.error("voice storage read failed", storageErr, { id: note.id });
      return res.sendStatus(503);
    }
    if (!bytes) return res.sendStatus(404);
    void db.query(
      `INSERT INTO media_access_audit (media_table, media_id, viewer_id, storage_driver, served_via)
       VALUES ('encrypted_voice_notes', $1, $2, $3, $4)`,
      [note.id, req.user.id, note.storage_driver || "postgres", servedVia]
    ).catch(() => {});
    res
      .set({
        "Content-Type": note.content_type,
        "Content-Length": String(note.bytes),
        "X-Voice-Codec": note.codec,
        "X-Voice-Duration-Ms": String(note.duration_ms),
      })
      .send(bytes);
  } catch (err) {
    logger.error("voice download failed", err);
    res.sendStatus(500);
  }
});

async function cleanupExpiredVoiceNotes(io) {
  const expiredMsgs = await db.query(
    `UPDATE messages
     SET body = '', encrypted = false, voice_note_id = NULL, expires_at = NOW()
     WHERE is_voice = TRUE AND expires_at <= NOW() AND deleted_at IS NULL AND body <> ''
     RETURNING id, match_id`
  );
  const removed = await db.query(
    "DELETE FROM encrypted_voice_notes WHERE expires_at <= NOW() RETURNING id, match_id, storage_driver, storage_key"
  );
  for (const row of removed.rows) {
    if (row.storage_key) void objectStorage.deleteObject(row.storage_driver, row.storage_key).catch(() => {});
  }
  for (const matchId of new Set([...expiredMsgs.rows, ...removed.rows].map((r) => r.match_id))) {
    const match = (await db.query(`SELECT * FROM matches m WHERE id = $1 AND ${activeMatch("m")}`, [matchId])).rows[0];
    if (match) emitToMatch(io, match, "media_expired", { match_id: matchId });
  }
  return { messages: expiredMsgs.rowCount, notes: removed.rowCount };
}

module.exports = {
  router,
  cleanupExpiredVoiceNotes,
  looksLikePlaintextAudio,
  normalizeCodec,
  ALLOWED_CODECS,
  ENCRYPTED_MEDIA,
  ENCRYPTION_OVERHEAD_BYTES,
  MAX_VOICE_PLAINTEXT_BYTES,
  MAX_VOICE_ENCRYPTED_BYTES,
  MIN_VOICE_DURATION_MS,
  MAX_VOICE_DURATION_MS,
};
