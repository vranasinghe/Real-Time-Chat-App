// Private photo album. Mounted at /api/private-photos.
//
// A member keeps up to six photos and opens the whole album to one match at a time. A match alone
// reveals nothing. Every read checks, in SQL, that the match is still active, that the owner still
// shares with it and that the owner is still an eligible member, so unmatching, blocking, suspension
// and "stop sharing" all take effect on the next request. Anyone else gets the same 404 as for a
// photo that does not exist.

const express = require("express");
const { randomUUID } = require("node:crypto");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { detectImageType, MAX_IMAGE_BYTES } = require("./images");
const { emitToMatch } = require("./realtime");
const { candidateSql, requireEligible } = require("./eligibility");
const { activeMatch, findMatch } = require("./memberSafety");

const MAX_PRIVATE_PHOTOS = 6;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router = express.Router();
const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many uploads. Please try again in a few minutes." },
});

function membersOnly(req, res, next) {
  if (req.account.is_demo) return res.status(403).json({ error: "Private photos are available with a member account." });
  next();
}
const member = [authenticateToken, requireEligible, membersOnly];

const publicPhoto = ({ id, created_at }) => ({ id, url: `/api/private-photos/${id}`, created_at });
const unavailable = (res) => res.status(404).json({ error: "This conversation is unavailable." });
const failed = (res, err, what) => {
  logger.error(`private photos: ${what} failed`, err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
};

// Photos in `f` that member `viewer` may see because the owner shares with an active match of theirs.
const sharedWith = (viewer) => `f.deleted_at IS NULL AND f.owner_id <> ${viewer} AND EXISTS (
  SELECT 1 FROM private_photo_shares s
  JOIN matches m ON m.id = s.match_id
  JOIN profiles owner ON owner.id = s.owner_id
  WHERE s.owner_id = f.owner_id AND (m.user_a = ${viewer} OR m.user_b = ${viewer})
    AND ${activeMatch("m")} AND ${candidateSql("owner")}
)`;

/** Locks and returns the photo if `viewerId` can see `ownerId`'s photo now; used when reporting it. */
async function lockSharedPhoto(query, photoId, viewerId, ownerId) {
  const found = await query(
    `SELECT f.id FROM private_photos f WHERE f.id = $1 AND f.owner_id = $3 AND ${sharedWith("$2")} FOR UPDATE OF f`,
    [photoId, viewerId, ownerId]
  );
  return found.rows[0] ?? null;
}

const activeShares = (ownerId) => db.query(
  `SELECT m.* FROM private_photo_shares s JOIN matches m ON m.id = s.match_id WHERE s.owner_id = $1 AND ${activeMatch("m")}`,
  [ownerId]
);

// The event only says "ask again"; it never carries photos. A failure here must not fail the change itself.
const announce = (req, match) => emitToMatch(req.app.get("socketio"), match, "private_photos_changed", { match_id: match.id });
async function announceAlbum(req) {
  try {
    for (const match of (await activeShares(req.user.id)).rows) announce(req, match);
  } catch (err) {
    logger.error("private photos: announcing a change failed", err);
  }
}

router.get("/", member, async (req, res) => {
  try {
    const photos = await db.query(
      "SELECT id, created_at FROM private_photos WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY created_at, id",
      [req.user.id]
    );
    const shares = await activeShares(req.user.id);
    res.set("Cache-Control", "no-store").json({
      photos: photos.rows.map(publicPhoto), maximum: MAX_PRIVATE_PHOTOS, shared_with: shares.rowCount,
    });
  } catch (err) { failed(res, err, "album"); }
});

// Authenticate BEFORE reading the body, so anonymous callers cannot make us read 5 MB.
router.post("/", uploadLimiter, member, express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Choose a photo to upload." });
  const contentType = detectImageType(req.body);
  if (!contentType) return res.status(400).json({ error: "Use a JPEG, PNG, WebP or GIF photo." });
  try {
    const saved = await db.withTransaction(async (q) => {
      // Serialize uploads by one member so parallel requests cannot pass the limit.
      await q("SELECT id FROM profiles WHERE id = $1 FOR UPDATE", [req.user.id]);
      const count = await q("SELECT count(*)::int AS n FROM private_photos WHERE owner_id = $1 AND deleted_at IS NULL", [req.user.id]);
      if (count.rows[0].n >= MAX_PRIVATE_PHOTOS) return null;
      return (await q(
        `INSERT INTO private_photos (id, owner_id, content_type, data, bytes, created_at)
         VALUES ($1, $2, $3, $4, $5, clock_timestamp()) RETURNING id, created_at`,
        [randomUUID(), req.user.id, contentType, req.body, req.body.length]
      )).rows[0];
    });
    if (!saved) return res.status(409).json({ error: `You can keep up to ${MAX_PRIVATE_PHOTOS} private photos. Remove one first.`, code: "album_full" });
    await announceAlbum(req);
    res.status(201).json(publicPhoto(saved));
  } catch (err) { failed(res, err, "upload"); }
});

router.get("/:id", member, async (req, res) => {
  res.set({ "Cache-Control": "private, no-store, max-age=0", "Cross-Origin-Resource-Policy": "cross-origin" });
  if (!UUID.test(req.params.id)) return res.sendStatus(404);
  try {
    const photo = (await db.query(
      `SELECT f.content_type, f.data FROM private_photos f
       WHERE f.id = $1 AND ((f.owner_id = $2 AND f.deleted_at IS NULL) OR (${sharedWith("$2")}))`,
      [req.params.id, req.user.id]
    )).rows[0];
    if (!photo) return res.sendStatus(404);
    res.set("Content-Type", photo.content_type).send(photo.data);
  } catch (err) {
    logger.error("private photos: fetch failed", err);
    res.sendStatus(500);
  }
});

router.delete("/:id", member, async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: "Photo not found." });
  try {
    const removed = await db.withTransaction(async (q) => {
      // The row lock orders this against a report being filed for the same photo.
      const photo = await q("SELECT id FROM private_photos WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL FOR UPDATE", [req.params.id, req.user.id]);
      if (!photo.rowCount) return false;
      const open = await q("SELECT 1 FROM user_reports WHERE private_photo_id = $1 AND reviewed_at IS NULL LIMIT 1", [req.params.id]);
      await q(open.rowCount
        ? "UPDATE private_photos SET deleted_at = now() WHERE id = $1"
        : "DELETE FROM private_photos WHERE id = $1", [req.params.id]);
      return true;
    });
    if (!removed) return res.status(404).json({ error: "Photo not found." });
    await announceAlbum(req);
    res.sendStatus(204);
  } catch (err) { failed(res, err, "delete"); }
});

router.get("/matches/:matchId", member, async (req, res) => {
  const me = req.user.id;
  try {
    const match = await findMatch(db.query, req.params.matchId, me);
    if (!match) return unavailable(res);
    const partner = match.user_a === me ? match.user_b : match.user_a;
    const state = (await db.query(
      `SELECT EXISTS (SELECT 1 FROM private_photo_shares WHERE match_id = $1 AND owner_id = $2) AS sharing,
              (SELECT count(*)::int FROM private_photos WHERE owner_id = $2 AND deleted_at IS NULL) AS my_count,
              EXISTS (SELECT 1 FROM private_photo_shares s JOIN profiles p ON p.id = s.owner_id
                      WHERE s.match_id = $1 AND s.owner_id = $3 AND ${candidateSql("p")}) AS partner_sharing`,
      [match.id, me, partner]
    )).rows[0];
    const photos = state.partner_sharing
      ? (await db.query(`SELECT f.id, f.created_at FROM private_photos f WHERE f.owner_id = $1 AND ${sharedWith("$2")} ORDER BY f.created_at, f.id`, [partner, me])).rows
      : [];
    res.set("Cache-Control", "no-store").json({ ...state, photos: photos.map(publicPhoto) });
  } catch (err) { failed(res, err, "match album"); }
});

router.put("/matches/:matchId/share", member, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return null;
      const any = await q("SELECT 1 FROM private_photos WHERE owner_id = $1 AND deleted_at IS NULL LIMIT 1", [req.user.id]);
      if (!any.rowCount) return { empty: true };
      const added = await q("INSERT INTO private_photo_shares (match_id, owner_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [match.id, req.user.id]);
      return { match, changed: !!added.rowCount };
    });
    if (!result) return unavailable(res);
    if (result.empty) return res.status(409).json({ error: "Add a private photo first.", code: "album_empty" });
    if (result.changed) announce(req, result.match);
    res.json({ sharing: true });
  } catch (err) { failed(res, err, "share"); }
});

router.delete("/matches/:matchId/share", member, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return null;
      const removed = await q("DELETE FROM private_photo_shares WHERE match_id = $1 AND owner_id = $2", [match.id, req.user.id]);
      return { match, changed: !!removed.rowCount };
    });
    if (!result) return unavailable(res);
    if (result.changed) announce(req, result.match);
    res.json({ sharing: false });
  } catch (err) { failed(res, err, "stop sharing"); }
});

/** Really deletes photos their owner removed, once no open report needs them. Runs on the cleanup timer. */
async function purgeReviewedPhotos() {
  const purged = await db.query(
    `DELETE FROM private_photos f WHERE f.deleted_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM user_reports r WHERE r.private_photo_id = f.id AND r.reviewed_at IS NULL)`
  );
  return purged.rowCount;
}

module.exports = { router, lockSharedPhoto, purgeReviewedPhotos, MAX_PRIVATE_PHOTOS };
