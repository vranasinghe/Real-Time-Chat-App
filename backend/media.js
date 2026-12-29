const express = require("express");
const crypto = require("node:crypto");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { detectImageType, MAX_IMAGE_BYTES } = require("./images");
const { emitToMatch, emitToUsers } = require("./realtime");
const eligibility = require("./eligibility");
const { requireEligible } = eligibility;

const { sameAudience, visibleTo } = require("./demoAudience");
const { activeMatch, findMatch, notBlocked, pairMatches } = require("./memberSafety");
const { isVideoStoriesEnabled, sanitizePublicImage } = require("./safety/mediaModeration");
const objectStorage = require("./infra/objectStorage");

const router = express.Router();
const storiesRouter = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
// A chat photo locked on the sender's device. The server cannot look inside, so it cannot check the image type.
const ENCRYPTED_MEDIA = "application/octet-stream";
const ENCRYPTION_BYTES = 48; // what locking adds to a photo

function detectMediaType(bytes) {
  const image = detectImageType(bytes);
  if (image) return { type: "image", contentType: image };
  if (bytes.length >= 16 && bytes.toString("ascii", 4, 8) === "ftyp") {
    const brands = bytes.toString("ascii", 8, Math.min(bytes.length, 40));
    if (/avif|avis|heic|heix|mif1/.test(brands)) return null;
    if (/qt  /.test(brands)) return { type: "video", contentType: "video/quicktime" };
    if (/isom|iso[2-9]|mp4[12]|avc1|M4V /.test(brands)) return { type: "video", contentType: "video/mp4" };
  }
  if (bytes.length >= 8 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && bytes.subarray(0, 4096).includes(Buffer.from("webm"))) return { type: "video", contentType: "video/webm" };
  return null;
}

const uploadLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const readLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: parseInt(process.env.MEDIA_READ_RATE_LIMIT, 10) || 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many media requests. Please try again shortly." },
});
const checkChatSizeHeader = (req, res, next) => {
  if (req.query.purpose === "chat") {
    const len = Number(req.headers["content-length"]);
    const max = MAX_IMAGE_BYTES + (req.query.encrypted === "1" ? ENCRYPTION_BYTES : 0);
    if (Number.isFinite(len) && len > max) return res.status(413).json({ error: "Photos must be 5 MB or smaller." });
  }
  next();
};
router.post("/", uploadLimiter, authenticateToken, requireEligible, checkChatSizeHeader, express.raw({ type: () => true, limit: "25mb" }), async (req, res) => {
  const purpose = req.query.purpose;
  const matchId = typeof req.query.matchId === "string" ? req.query.matchId : null;
  if (!["chat", "story"].includes(purpose)) return res.status(400).json({ error: "Choose chat or story media." });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Choose a photo or video to upload." });
  const encrypted = purpose === "chat" && req.query.encrypted === "1";
  const format = encrypted ? { type: "image", contentType: ENCRYPTED_MEDIA } : detectMediaType(req.body);
  if (!format) return res.status(400).json({ error: "Use JPEG, PNG, WebP, GIF, MP4, MOV or WebM media." });
  if (format.type === "image" && req.body.length > MAX_IMAGE_BYTES + (encrypted ? ENCRYPTION_BYTES : 0)) return res.status(413).json({ error: "Photos must be 5 MB or smaller." });
  if (purpose === "chat" && format.type !== "image") return res.status(400).json({ error: "Chat attachments support photos." });
  if (purpose === "story" && format.type === "video" && !isVideoStoriesEnabled()) {
    return res.status(403).json({
      code: "video_stories_disabled",
      error: "Video stories are disabled until video processing and moderation are enabled.",
    });
  }
  let storedBytes = req.body;
  let storedContentType = format.contentType;
  if (purpose === "story" && !encrypted && format.type === "image") {
    const sanitized = sanitizePublicImage(req.body, { allowGif: true });
    if (!sanitized.ok) {
      return res.status(400).json({ code: sanitized.code, error: sanitized.error });
    }
    storedBytes = sanitized.buffer;
    storedContentType = sanitized.contentType;
  }
  try {
    const saved = await db.withTransaction(async query => {
      // Serialize quota checks for simultaneous uploads by the same account.
      await query("SELECT id FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id]);
      if (purpose === "chat" && !(await findMatch(query, matchId, req.user.id, { lock: true }))) return null;
      const quota = await query("SELECT count(*)::int AS count, COALESCE(SUM(bytes),0)::bigint AS bytes FROM ephemeral_media WHERE owner_id = $1 AND expires_at > NOW()", [req.user.id]);
      if (quota.rows[0].count >= 100 || Number(quota.rows[0].bytes) + storedBytes.length > 250 * 1024 * 1024) throw new Error("media_quota");
      const mediaId = crypto.randomUUID();
      const stored = await objectStorage.putObject(objectStorage.buildObjectKey("ephemeral", mediaId), storedBytes, {
        contentType: storedContentType,
      });
      const result = await query(
        `INSERT INTO ephemeral_media (id, owner_id, match_id, purpose, media_type, content_type, data, bytes, storage_driver, storage_key, storage_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, media_type, created_at, expires_at`,
        [mediaId, req.user.id, purpose === "chat" ? matchId : null, purpose, format.type, storedContentType, stored.inlineBytes, storedBytes.length, stored.driver, stored.key, stored.sha256]
      );
      return result.rows[0];
    });
    if (!saved) return res.status(403).json({ error: "This conversation is unavailable." });
    res.status(201).json({ ...saved, url: `/api/media/${saved.id}` });
  } catch (err) {
    if (err.message === "media_quota") return res.status(429).json({ error: "Your media storage is full. Try again after older uploads expire." });
    logger.error("media upload failed", err);
    res.status(500).json({ error: "Could not upload media. Try again." });
  }
});

// No caches: access and the exact 12-hour deadline are checked on every request,
// including video range requests. Range slices read only the requested bytes from Postgres.
router.get("/:id", readLimiter, authenticateToken, requireEligible, async (req, res) => {
  res.set({ "Cache-Control": "private, no-store, max-age=0", "Cross-Origin-Resource-Policy": "cross-origin" });
  if (!UUID.test(req.params.id)) return res.sendStatus(404);
  const storyAudienceOk = `(NOT COALESCE((p.privacy_settings->>'stories_matches_only')::boolean, false) OR EXISTS (
    SELECT 1 FROM matches sm WHERE ${pairMatches("sm", "$2", "p.id")} AND ${activeMatch("sm")}
  ))`;
  const accessWhere = `e.id = $1 AND e.expires_at > NOW() AND (
    (e.purpose = 'chat' AND EXISTS (SELECT 1 FROM matches m WHERE m.id = e.match_id AND (m.user_a = $2 OR m.user_b = $2) AND ${activeMatch("m")}))
    OR (e.purpose = 'story' AND e.moderation_status = 'approved' AND (e.owner_id = $2 OR (EXISTS (SELECT 1 FROM stories s WHERE s.media_id = e.id)
      AND ${eligibility.candidateSql("p")} AND ${notBlocked("$2", "p.id")}
      AND ${visibleTo("$2", "p")} AND ${storyAudienceOk}))))`;
  try {
    if (req.headers.range) {
      const meta = (
        await db.query(
          `SELECT e.content_type, e.bytes, e.storage_driver, e.storage_key, e.storage_sha256 FROM ephemeral_media e JOIN profiles p ON p.id = e.owner_id WHERE ${accessWhere}`,
          [req.params.id, req.user.id]
        )
      ).rows[0];
      if (!meta) return res.sendStatus(404);
      res.set({ "Content-Type": meta.content_type, "Accept-Ranges": "bytes" });
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      const start = range?.[1] ? Number(range[1]) : range?.[2] ? Math.max(0, meta.bytes - Number(range[2])) : NaN;
      const end = range?.[1] && range?.[2] ? Math.min(Number(range[2]), meta.bytes - 1) : meta.bytes - 1;
      if (!Number.isSafeInteger(start) || start < 0 || start >= meta.bytes || end < start) {
        return res.status(416).set("Content-Range", `bytes */${meta.bytes}`).end();
      }
      const len = end - start + 1;
      let sliceBytes;
      if (meta.storage_driver && meta.storage_driver !== "postgres" && meta.storage_key) {
        try {
          const full = await objectStorage.readMediaBytes(meta);
          sliceBytes = full ? full.subarray(start, end + 1) : null;
        } catch (storageErr) {
          logger.error("ephemeral media range storage read failed", storageErr);
          return res.sendStatus(503);
        }
      } else {
        const slice = (
          await db.query(
            `SELECT substring(e.data FROM $3 FOR $4) AS data FROM ephemeral_media e JOIN profiles p ON p.id = e.owner_id WHERE ${accessWhere}`,
            [req.params.id, req.user.id, start + 1, len]
          )
        ).rows[0];
        sliceBytes = slice?.data || null;
      }
      if (!sliceBytes) return res.sendStatus(404);
      return res.status(206).set({ "Content-Range": `bytes ${start}-${end}/${meta.bytes}`, "Content-Length": String(len) }).send(sliceBytes);
    }
    const result = await db.query(
      `SELECT e.id, e.content_type, e.bytes, e.data, e.storage_driver, e.storage_key, e.storage_sha256 FROM ephemeral_media e JOIN profiles p ON p.id = e.owner_id WHERE ${accessWhere}`,
      [req.params.id, req.user.id]
    );
    const media = result.rows[0];
    if (!media) return res.sendStatus(404);
    let bytes;
    try {
      bytes = await objectStorage.readMediaBytes(media);
    } catch (storageErr) {
      logger.error("ephemeral media storage read failed", storageErr, { id: media.id });
      return res.sendStatus(503);
    }
    if (!bytes) return res.sendStatus(404);
    res.set({ "Content-Type": media.content_type, "Accept-Ranges": "bytes", "Content-Length": String(media.bytes) }).send(bytes);
  } catch (err) { logger.error("media fetch failed", err); res.sendStatus(500); }
});

const STORY_FIELDS = `s.id, s.user_id, p.name AS user_name, COALESCE(p.photos[1], '') AS user_avatar,
  '/api/media/' || e.id AS media_url, e.media_type, s.created_at, e.expires_at`;

async function notifyStoryViewers(io, ownerIds) {
  if (!io || !ownerIds.length) return;
  const connected = [...new Set([...io.sockets.sockets.values()].map(socket => socket.data.userId))];
  if (!connected.length) return;
  try {
    const viewers = await db.query(`SELECT p.id FROM profiles p WHERE p.id = ANY($1)
      AND ${eligibility.candidateSql("p")} AND EXISTS (
        SELECT 1 FROM profiles owner WHERE owner.id = ANY($2)
          AND ${sameAudience("owner", "p")} AND ${notBlocked("p.id", "owner.id")}
      )`, [connected, ownerIds]);
    emitToUsers(io, viewers.rows.map(viewer => viewer.id), "stories_changed");
  } catch (err) {
    logger.error("Story notification failed", err);
  }
}

storiesRouter.use(authenticateToken, requireEligible);
storiesRouter.get("/", async (req, res) => {
  try {
    const result = await db.query(`SELECT ${STORY_FIELDS} FROM stories s JOIN ephemeral_media e ON e.id = s.media_id JOIN profiles p ON p.id = s.user_id
      WHERE e.expires_at > NOW() AND e.moderation_status = 'approved'
        AND ${notBlocked("$1", "p.id")}
        AND NOT EXISTS (SELECT 1 FROM user_mutes um WHERE um.muter_id = $1 AND um.muted_id = p.id)
        AND (p.id = $1 OR (
          ${eligibility.candidateSql("p")}
          AND (NOT COALESCE((p.privacy_settings->>'stories_matches_only')::boolean, false)
            OR EXISTS (SELECT 1 FROM matches sm WHERE ${pairMatches("sm", "$1", "p.id")} AND ${activeMatch("sm")}))
        ))
        AND ${visibleTo("$1", "p")}
      ORDER BY s.created_at DESC LIMIT 200`, [req.user.id]);
    res.set("Cache-Control", "no-store").json(result.rows);
  } catch (err) { logger.error("story feed failed", err); res.status(500).json({ error: "Could not load statuses." }); }
});
storiesRouter.post("/", async (req, res) => {
  const mediaId = req.body?.media_id;
  if (typeof mediaId !== "string" || !UUID.test(mediaId)) return res.status(400).json({ error: "Upload a photo or video first." });
  try {
    const inserted = await db.query(`INSERT INTO stories (id, user_id, media_id)
      SELECT $1::uuid, $2::varchar, id FROM ephemeral_media WHERE id = $3::uuid AND owner_id = $2::varchar AND purpose = 'story' AND expires_at > NOW()
      ON CONFLICT (media_id) DO NOTHING RETURNING id`, [crypto.randomUUID(), req.user.id, mediaId]);
    const result = await db.query(`SELECT ${STORY_FIELDS} FROM stories s JOIN ephemeral_media e ON e.id = s.media_id JOIN profiles p ON p.id = s.user_id
      WHERE e.id = $1 AND s.user_id = $2 AND e.expires_at > NOW()`, [mediaId, req.user.id]);
    if (!result.rows.length) return res.status(400).json({ error: "Media is unavailable or expired. Upload it again." });
    if (inserted.rowCount) await notifyStoryViewers(req.app.get("socketio"), [req.user.id]);
    res.status(inserted.rows.length ? 201 : 200).json(result.rows[0]);
  } catch (err) { logger.error("story publish failed", err); res.status(500).json({ error: "Could not publish status." }); }
});
storiesRouter.delete("/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) return res.sendStatus(404);
  try {
    const result = await db.query(`DELETE FROM ephemeral_media WHERE id IN (SELECT media_id FROM stories WHERE id = $1 AND user_id = $2) RETURNING id`, [req.params.id, req.user.id]);
    if (!result.rows.length) return res.sendStatus(404);
    await notifyStoryViewers(req.app.get("socketio"), [req.user.id]);
    res.sendStatus(204);
  } catch (err) { logger.error("story delete failed", err); res.sendStatus(500); }
});

async function cleanupExpiredMedia(io) {
  const expired = await db.query(`DELETE FROM messages WHERE expires_at <= NOW() RETURNING id, match_id`);
  const media = await db.query("DELETE FROM ephemeral_media WHERE expires_at <= NOW() RETURNING owner_id, purpose");
  for (const matchId of new Set(expired.rows.map(m => m.match_id))) {
    const match = (await db.query(`SELECT * FROM matches m WHERE id = $1 AND ${activeMatch("m")}`, [matchId])).rows[0];
    emitToMatch(io, match, "media_expired", { match_id: matchId });
  }
  const owners = [...new Set(media.rows.filter(row => row.purpose === "story").map(row => row.owner_id))];
  await notifyStoryViewers(io, owners);
  return { messages: expired.rowCount, media: media.rowCount };
}

module.exports = { router, storiesRouter, cleanupExpiredMedia, detectMediaType, ENCRYPTED_MEDIA, MAX_VIDEO_BYTES };
