// Private photo album. Mounted at /api/private-photos.
//
// Supports BOTH:
//   1. Whole-album sharing per match (`private_photo_shares`: PUT/DELETE /matches/:matchId/share)
//   2. Per-photo sharing with optional `view_once` and `expires_at` (`private_photo_grants`:
//      PUT/DELETE /matches/:matchId/photos/:photoId/share + atomic POST .../consume)
//
// Security invariants:
//   - Every read checks, in SQL, that the match is active (not blocked/unmatched), the owner is
//     eligible, and the share/grant is active, unrevoked, and unexpired.
//   - View-once grants CANNOT be read via GET /:id (preventing replay or thumbnail pre-fetch);
//     they are served strictly ONCE via atomic `FOR UPDATE` consumption on POST .../consume.
//   - Anyone unauthorized receives the same 404 as for a non-existent photo.

const express = require("express");
const { randomUUID } = require("node:crypto");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { detectImageType, MAX_IMAGE_BYTES } = require("./images");
const { emitToMatch, emitToUsers } = require("./realtime");
const { candidateSql, requireEligible } = require("./eligibility");
const { activeMatch, findMatch } = require("./memberSafety");
const { enqueueNotification } = require("./notifications/service");
const objectStorage = require("./infra/objectStorage");

const MAX_PRIVATE_PHOTOS = 6;
const ALLOWED_EXPIRY_HOURS = new Set([1, 24, 168]); // 1h, 24h, 7d
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router = express.Router();
const uploadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many uploads. Please try again in a few minutes." },
});

// Demo accounts are included: their matches exist only inside their own room, and deleting the room deletes the photos.
const member = [authenticateToken, requireEligible];

const publicPhoto = ({ id, created_at, grant_id = null, view_once = false, expires_at = null }) => ({
  id,
  url: `/api/private-photos/${id}`,
  created_at,
  ...(grant_id !== null || view_once || expires_at ? { grant_id, view_once: Boolean(view_once), expires_at: expires_at || null } : {}),
});
const unavailable = (res) => res.status(404).json({ error: "This conversation is unavailable." });
const failed = (res, err, what) => {
  logger.error(`private photos: ${what} failed`, err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
};

function parseGrantOptions(body) {
  const viewOnce = body?.view_once === true;
  const rawHours = body?.expires_in_hours;
  if (rawHours === undefined || rawHours === null || rawHours === "") {
    return { viewOnce, expiresAt: null, error: null };
  }
  const hours = Number(rawHours);
  if (!Number.isInteger(hours) || !ALLOWED_EXPIRY_HOURS.has(hours)) {
    return { viewOnce: false, expiresAt: null, error: "Expiry must be 1 hour, 24 hours, 7 days, or none." };
  }
  return { viewOnce, expiresAt: new Date(Date.now() + hours * 3600 * 1000).toISOString(), error: null };
}

// Photos in `f` that `viewer` may fetch via standard GET /:id (whole-album share OR non-view-once active grant).
const sharedForStandardRead = (viewer) => `f.deleted_at IS NULL AND f.owner_id <> ${viewer} AND (
  EXISTS (
    SELECT 1 FROM private_photo_shares s
    JOIN matches m ON m.id = s.match_id
    JOIN profiles owner ON owner.id = s.owner_id
    WHERE s.owner_id = f.owner_id AND (m.user_a = ${viewer} OR m.user_b = ${viewer})
      AND ${activeMatch("m")} AND ${candidateSql("owner")}
  )
  OR EXISTS (
    SELECT 1 FROM private_photo_grants g
    JOIN matches m ON m.id = g.match_id
    JOIN profiles owner ON owner.id = g.owner_id
    WHERE g.photo_id = f.id AND g.owner_id = f.owner_id
      AND (m.user_a = ${viewer} OR m.user_b = ${viewer})
      AND g.revoked_at IS NULL
      AND g.view_once = false
      AND (g.expires_at IS NULL OR g.expires_at > now())
      AND ${activeMatch("m")} AND ${candidateSql("owner")}
  )
)`;

// Photos in `f` that `viewer` can see or just viewed (within 10m for view-once safety reporting).
const sharedForReport = (viewer) => `f.deleted_at IS NULL AND f.owner_id <> ${viewer} AND (
  EXISTS (
    SELECT 1 FROM private_photo_shares s
    JOIN matches m ON m.id = s.match_id
    JOIN profiles owner ON owner.id = s.owner_id
    WHERE s.owner_id = f.owner_id AND (m.user_a = ${viewer} OR m.user_b = ${viewer})
      AND ${activeMatch("m")} AND ${candidateSql("owner")}
  )
  OR EXISTS (
    SELECT 1 FROM private_photo_grants g
    JOIN matches m ON m.id = g.match_id
    JOIN profiles owner ON owner.id = g.owner_id
    WHERE g.photo_id = f.id AND g.owner_id = f.owner_id
      AND (m.user_a = ${viewer} OR m.user_b = ${viewer})
      AND g.revoked_at IS NULL
      AND (g.expires_at IS NULL OR g.expires_at > now())
      AND (g.view_once = false OR g.viewed_at IS NULL OR g.viewed_at > now() - interval '10 minutes')
      AND ${activeMatch("m")} AND ${candidateSql("owner")}
  )
)`;

/** Locks and returns the photo if `viewerId` can see (or just viewed) `ownerId`'s photo; used when reporting it. */
async function lockSharedPhoto(query, photoId, viewerId, ownerId) {
  const found = await query(
    `SELECT f.id FROM private_photos f WHERE f.id = $1 AND f.owner_id = $3 AND ${sharedForReport("$2")} FOR UPDATE OF f`,
    [photoId, viewerId, ownerId]
  );
  return found.rows[0] ?? null;
}

const activeShares = (ownerId) => db.query(
  `SELECT DISTINCT m.* FROM matches m
   WHERE ${activeMatch("m")} AND (
     EXISTS (SELECT 1 FROM private_photo_shares s WHERE s.match_id = m.id AND s.owner_id = $1)
     OR EXISTS (
       SELECT 1 FROM private_photo_grants g
       WHERE g.match_id = m.id AND g.owner_id = $1
         AND g.revoked_at IS NULL
         AND (g.expires_at IS NULL OR g.expires_at > now())
         AND (g.view_once = false OR g.viewed_at IS NULL)
     )
   )`,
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
      const photoId = randomUUID();
      const stored = await objectStorage.putObject(objectStorage.buildObjectKey("private-photos", photoId), req.body, { contentType });
      return (await q(
        `INSERT INTO private_photos (id, owner_id, content_type, data, bytes, storage_driver, storage_key, storage_sha256, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp()) RETURNING id, created_at`,
        [photoId, req.user.id, contentType, stored.inlineBytes, req.body.length, stored.driver, stored.key, stored.sha256]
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
      `SELECT f.id, f.content_type, f.data, f.storage_driver, f.storage_key, f.storage_sha256 FROM private_photos f
       WHERE f.id = $1 AND ((f.owner_id = $2 AND f.deleted_at IS NULL) OR (${sharedForStandardRead("$2")}))`,
      [req.params.id, req.user.id]
    )).rows[0];
    if (!photo) return res.sendStatus(404);
    let bytes;
    let servedVia = "proxy";
    try {
      bytes = await objectStorage.readMediaBytes(photo);
      if (photo.storage_driver !== "postgres" && Buffer.isBuffer(photo.data) && photo.data.length > 0 && bytes === photo.data) {
        servedVia = "fallback_bytea";
      }
    } catch (storageErr) {
      logger.error("private photo storage read failed", storageErr, { id: photo.id });
      return res.sendStatus(503);
    }
    if (!bytes) return res.sendStatus(404);
    void db.query(
      `INSERT INTO media_access_audit (media_table, media_id, viewer_id, storage_driver, served_via)
       VALUES ('private_photos', $1, $2, $3, $4)`,
      [photo.id, req.user.id, photo.storage_driver || "postgres", servedVia]
    ).catch(() => {});
    res.set("Content-Type", photo.content_type).send(bytes);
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
      await q("UPDATE private_photo_grants SET revoked_at = now() WHERE photo_id = $1 AND revoked_at IS NULL", [req.params.id]);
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
                      WHERE s.match_id = $1 AND s.owner_id = $3 AND ${candidateSql("p")}) AS partner_album_sharing,
              EXISTS (SELECT 1 FROM profiles p WHERE p.id = $3 AND ${candidateSql("p")}) AS partner_eligible`,
      [match.id, me, partner]
    )).rows[0];

    let partnerPhotos = [];
    if (state.partner_eligible) {
      if (state.partner_album_sharing) {
        const rows = (await db.query(
          `SELECT f.id, f.created_at,
                  g.id AS grant_id,
                  false AS view_once,
                  g.expires_at
           FROM private_photos f
           LEFT JOIN private_photo_grants g
             ON g.photo_id = f.id AND g.match_id = $2 AND g.owner_id = $1 AND g.revoked_at IS NULL
           WHERE f.owner_id = $1 AND f.deleted_at IS NULL
           ORDER BY f.created_at, f.id`,
          [partner, match.id]
        )).rows;
        partnerPhotos = rows.map(publicPhoto);
      } else {
        const rows = (await db.query(
          `SELECT f.id, f.created_at, g.id AS grant_id, g.view_once, g.expires_at
           FROM private_photo_grants g
           JOIN private_photos f ON f.id = g.photo_id
           WHERE g.match_id = $2 AND g.owner_id = $1
             AND f.deleted_at IS NULL
             AND g.revoked_at IS NULL
             AND (g.expires_at IS NULL OR g.expires_at > now())
             AND (g.view_once = false OR g.viewed_at IS NULL)
           ORDER BY g.created_at, f.id`,
          [partner, match.id]
        )).rows;
        partnerPhotos = rows.map(publicPhoto);
      }
    }

    // Owner's own private photos annotated with per-photo grant state for this match.
    const myPhotoRows = (await db.query(
      `SELECT f.id, f.created_at,
              g.id AS grant_id, g.view_once, g.expires_at, g.viewed_at, g.revoked_at
       FROM private_photos f
       LEFT JOIN private_photo_grants g
         ON g.photo_id = f.id AND g.match_id = $2 AND g.owner_id = $1
       WHERE f.owner_id = $1 AND f.deleted_at IS NULL
       ORDER BY f.created_at, f.id`,
      [me, match.id]
    )).rows;

    const nowMs = Date.now();
    const myPhotos = myPhotoRows.map((row) => {
      const hasGrant = Boolean(row.grant_id && !row.revoked_at);
      const expired = Boolean(row.expires_at && new Date(row.expires_at).getTime() <= nowMs);
      const consumed = Boolean(row.view_once && row.viewed_at);
      return {
        id: row.id,
        url: `/api/private-photos/${row.id}`,
        created_at: row.created_at,
        grant: hasGrant ? {
          id: row.grant_id,
          view_once: Boolean(row.view_once),
          expires_at: row.expires_at || null,
          viewed_at: row.viewed_at || null,
          expired,
          consumed,
          active: !expired && !consumed,
        } : null,
      };
    });

    res.set("Cache-Control", "no-store").json({
      sharing: state.sharing,
      my_count: state.my_count,
      partner_sharing: Boolean(state.partner_album_sharing || partnerPhotos.length > 0),
      photos: partnerPhotos,
      my_photos: myPhotos,
    });
  } catch (err) { failed(res, err, "match album"); }
});

// Whole-album share (preserved for full backward compatibility).
router.put("/matches/:matchId/share", member, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return null;
      const any = await q("SELECT 1 FROM private_photos WHERE owner_id = $1 AND deleted_at IS NULL LIMIT 1", [req.user.id]);
      if (!any.rowCount) return { empty: true };
      const added = await q("INSERT INTO private_photo_shares (match_id, owner_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [match.id, req.user.id]);
      let notif = null;
      const partner = match.user_a === req.user.id ? match.user_b : match.user_a;
      if (added.rowCount) {
        notif = await enqueueNotification(q, {
          userId: partner,
          type: "private_photo_share",
          actorId: req.user.id,
          actorName: req.account?.name || null,
          entityId: match.id,
          deepLink: `/chat-thread?matchId=${encodeURIComponent(match.id)}`,
          dedupeKey: `privshare:${match.id}:${req.user.id}:${Date.now()}`,
          metadata: { match_id: match.id },
        });
      }
      return { match, changed: !!added.rowCount, partner, notif };
    });
    if (!result) return unavailable(res);
    if (result.empty) return res.status(409).json({ error: "Add a private photo first.", code: "album_empty" });
    if (result.changed) {
      announce(req, result.match);
      if (result.notif) emitToUsers(req.app.get("socketio"), [result.partner], "notification_created", result.notif);
    }
    res.json({ sharing: true });
  } catch (err) { failed(res, err, "share"); }
});

router.delete("/matches/:matchId/share", member, async (req, res) => {
  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return null;
      const removed = await q("DELETE FROM private_photo_shares WHERE match_id = $1 AND owner_id = $2", [match.id, req.user.id]);
      const revokedGrants = await q(
        "UPDATE private_photo_grants SET revoked_at = now() WHERE match_id = $1 AND owner_id = $2 AND revoked_at IS NULL",
        [match.id, req.user.id]
      );
      return { match, changed: Boolean(removed.rowCount || revokedGrants.rowCount) };
    });
    if (!result) return unavailable(res);
    if (result.changed) announce(req, result.match);
    res.json({ sharing: false });
  } catch (err) { failed(res, err, "stop sharing"); }
});

// Per-photo share with optional `view_once` and `expires_in_hours` (1 | 24 | 168 | null).
router.put("/matches/:matchId/photos/:photoId/share", member, async (req, res) => {
  if (!UUID.test(req.params.photoId)) return res.status(404).json({ error: "Photo not found." });
  const { viewOnce, expiresAt, error: optError } = parseGrantOptions(req.body);
  if (optError) return res.status(400).json({ error: optError });

  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return { kind: "no_match" };
      const owned = await q(
        "SELECT id FROM private_photos WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL",
        [req.params.photoId, req.user.id]
      );
      if (!owned.rowCount) return { kind: "no_photo" };

      const grant = (await q(
        `INSERT INTO private_photo_grants (match_id, photo_id, owner_id, view_once, expires_at, viewed_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, NULL, NULL)
         ON CONFLICT (match_id, photo_id)
         DO UPDATE SET view_once = EXCLUDED.view_once,
                       expires_at = EXCLUDED.expires_at,
                       viewed_at = NULL,
                       revoked_at = NULL,
                       created_at = now()
         RETURNING id, match_id, photo_id, view_once, expires_at, viewed_at, created_at`,
        [match.id, req.params.photoId, req.user.id, viewOnce, expiresAt]
      )).rows[0];

      const partner = match.user_a === req.user.id ? match.user_b : match.user_a;
      const notif = await enqueueNotification(q, {
        userId: partner,
        type: "private_photo_share",
        actorId: req.user.id,
        actorName: req.account?.name || null,
        entityId: match.id,
        deepLink: `/chat-thread?matchId=${encodeURIComponent(match.id)}`,
        dedupeKey: `privgrant:${match.id}:${req.params.photoId}:${Date.now()}`,
        metadata: { match_id: match.id, view_once: viewOnce },
      });
      return { kind: "ok", match, partner, grant, notif };
    });

    if (result.kind === "no_match") return unavailable(res);
    if (result.kind === "no_photo") return res.status(404).json({ error: "Photo not found." });

    announce(req, result.match);
    if (result.notif) emitToUsers(req.app.get("socketio"), [result.partner], "notification_created", result.notif);
    res.json({ grant: result.grant });
  } catch (err) { failed(res, err, "per-photo share"); }
});

// Revoke a single per-photo share grant.
router.delete("/matches/:matchId/photos/:photoId/share", member, async (req, res) => {
  if (!UUID.test(req.params.photoId)) return res.status(404).json({ error: "Photo not found." });
  try {
    const result = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id, { lock: true });
      if (!match) return null;
      const revoked = await q(
        `UPDATE private_photo_grants
         SET revoked_at = now()
         WHERE match_id = $1 AND photo_id = $2 AND owner_id = $3 AND revoked_at IS NULL`,
        [match.id, req.params.photoId, req.user.id]
      );
      return { match, changed: Boolean(revoked.rowCount) };
    });
    if (!result) return unavailable(res);
    if (result.changed) announce(req, result.match);
    res.json({ revoked: true });
  } catch (err) { failed(res, err, "revoke per-photo share"); }
});

// Atomic view-once consumption: locks grant FOR UPDATE, marks viewed_at = now(), and returns bytes ONCE.
router.post("/matches/:matchId/photos/:photoId/consume", member, async (req, res) => {
  res.set("Cache-Control", "private, no-store, max-age=0");
  if (!UUID.test(req.params.photoId)) return res.status(404).json({ error: "Photo is no longer available." });

  try {
    const consumed = await db.withTransaction(async (q) => {
      const match = await findMatch(q, req.params.matchId, req.user.id);
      if (!match) return { kind: "gone" };
      const partner = match.user_a === req.user.id ? match.user_b : match.user_a;

      const grant = (await q(
        `SELECT g.id, g.photo_id, g.owner_id, g.view_once, g.expires_at, g.viewed_at, g.revoked_at,
                f.content_type, f.data, f.storage_driver, f.storage_key, f.storage_sha256
         FROM private_photo_grants g
         JOIN private_photos f ON f.id = g.photo_id
         JOIN profiles owner ON owner.id = g.owner_id
         WHERE g.match_id = $1 AND g.photo_id = $2 AND g.owner_id = $3
           AND f.deleted_at IS NULL
           AND ${candidateSql("owner")}
         FOR UPDATE OF g`,
        [match.id, req.params.photoId, partner]
      )).rows[0];

      if (!grant || grant.revoked_at) return { kind: "gone" };
      if (grant.expires_at && new Date(grant.expires_at).getTime() <= Date.now()) return { kind: "gone" };
      if (grant.view_once && grant.viewed_at) return { kind: "gone" };

      const viewed = (await q(
        "UPDATE private_photo_grants SET viewed_at = now() WHERE id = $1 RETURNING viewed_at",
        [grant.id]
      )).rows[0];

      return { kind: "ok", match, photo: grant, viewedAt: viewed.viewed_at };
    });

    if (consumed.kind !== "ok") {
      return res.status(404).json({ error: "This view-once photo is no longer available.", code: "photo_unavailable" });
    }

    let bytes;
    try {
      bytes = await objectStorage.readMediaBytes(consumed.photo);
    } catch (storageErr) {
      logger.error("private photo view-once storage read failed", storageErr, { id: consumed.photo.photo_id });
      return res.status(503).json({ error: "Could not load photo. Please try again." });
    }
    if (!bytes) return res.status(404).json({ error: "This view-once photo is no longer available." });

    void db.query(
      `INSERT INTO media_access_audit (media_table, media_id, viewer_id, storage_driver, served_via)
       VALUES ('private_photos', $1, $2, $3, 'view_once_consume')`,
      [consumed.photo.photo_id, req.user.id, consumed.photo.storage_driver || "postgres"]
    ).catch(() => {});

    announce(req, consumed.match);
    res.json({
      photo_id: consumed.photo.photo_id,
      content_type: consumed.photo.content_type,
      data_base64: bytes.toString("base64"),
      viewed_at: consumed.viewedAt,
      view_once: Boolean(consumed.photo.view_once),
    });
  } catch (err) { failed(res, err, "consume view-once"); }
});

/** Really deletes photos their owner removed, once no open report needs them. Runs on the cleanup timer. */
async function purgeReviewedPhotos() {
  const purged = await db.query(
    `DELETE FROM private_photos f WHERE f.deleted_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM user_reports r WHERE r.private_photo_id = f.id AND r.reviewed_at IS NULL)`
  );
  return purged.rowCount;
}

/** Revokes expired per-photo grants in DB so stale rows stay cleanly marked. */
async function purgeExpiredGrants() {
  const updated = await db.query(
    `UPDATE private_photo_grants
     SET revoked_at = now()
     WHERE revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()`
  );
  return updated.rowCount;
}

module.exports = {
  router,
  lockSharedPhoto,
  purgeReviewedPhotos,
  purgeExpiredGrants,
  parseGrantOptions,
  MAX_PRIVATE_PHOTOS,
  ALLOWED_EXPIRY_HOURS,
};
