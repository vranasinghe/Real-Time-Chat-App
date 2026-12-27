const express = require("express");
const crypto = require("crypto");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { emitToMatch } = require("./realtime");
const eligibility = require("./eligibility");
const { requireEligible } = eligibility;
const { activeMatch, canConnect, findMatch, lockPair } = require("./memberSafety");
const { visibleTo } = require("./demoAudience");
const { ENCRYPTED_MEDIA } = require("./media");
const { unmatch } = require("./safetyRoutes");
const { publicKeysSql, refuseContent } = require("./encryptionKeys");
const { maxEnvelopeLength } = require("./messageEnvelope");

// Is this member a visible, eligible member right now? (Used for the OTHER side of a conversation.)
async function isEligibleMember(userId, query = db.query) {
  const r = await query(`SELECT 1 FROM profiles p WHERE p.id = $1 AND ${eligibility.candidateSql("p")}`, [userId]);
  return r.rows.length > 0;
}

const router = express.Router();

// Two users may only be matched once they have both swiped like/super on each other
async function hasMutualLike(query, userA, userB) {
  const result = await query(
    `SELECT 1 FROM swipes
     WHERE swiper_id = $1 AND swipee_id = $2 AND direction IN ('like', 'super')
       AND EXISTS (
         SELECT 1 FROM swipes
         WHERE swiper_id = $2 AND swipee_id = $1 AND direction IN ('like', 'super')
       )`,
    [userA, userB]
  );
  return result.rows.length > 0;
}

const MAX_MESSAGE_LENGTH = 2000;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MESSAGE_KINDS = new Set(["text", "image", "location"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Route: Conversation list — every match with the other user's profile, the last
// message, my unread count and how far the other user has read, in ONE query.
// Served at both "/" (backwards compatible) and "/conversations".
async function listConversations(req, res) {
  const userId = req.user.id;

  try {
    const result = await db.query(
      `SELECT m.*,
              json_build_object(
                'id', p.id,
                'name', p.name,
                'photos', p.photos,
                'birthdate', p.birthdate,
                'bio', p.bio,
                'gender', p.gender,
                'looking_for', p.looking_for,
                'interests', p.interests,
                'is_online', p.is_online,
                'public_keys', ${publicKeysSql("p.id")}
              ) AS other_user,
              lm.last_message,
              COALESCE(uc.unread, 0)::int AS unread_count,
              COALESCE(other_read.last_read_message_id, 0) AS other_last_read_message_id
       FROM matches m
       INNER JOIN profiles p ON (p.id = CASE WHEN m.user_a = $1 THEN m.user_b ELSE m.user_a END)
       LEFT JOIN match_reads my_read ON my_read.match_id = m.id AND my_read.user_id = $1
       LEFT JOIN match_reads other_read ON other_read.match_id = m.id AND other_read.user_id = p.id
       LEFT JOIN LATERAL (
         SELECT row_to_json(x) AS last_message
         FROM (SELECT * FROM messages WHERE match_id = m.id AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY id DESC LIMIT 1) x
       ) lm ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS unread FROM messages
         WHERE match_id = m.id AND sender_id <> $1
           AND (expires_at IS NULL OR expires_at > NOW())
           AND id > COALESCE(my_read.last_read_message_id, 0)
       ) uc ON true
       WHERE (m.user_a = $1 OR m.user_b = $1) AND ${activeMatch("m")}
       ORDER BY COALESCE((lm.last_message->>'created_at')::timestamptz, m.created_at) DESC`,
      [userId]
    );

    res.status(200).json(result.rows);
  } catch (err) {
    logger.error("Get conversations error:", err);
    res.status(500).json({ error: "Internal server error fetching conversations" });
  }
}

router.get("/", authenticateToken, requireEligible, listConversations);
router.get("/conversations", authenticateToken, requireEligible, listConversations);

// Both message shortcuts use the same eligibility, audience and pair checks.
async function quickMatch(req, res) {
  const userId = req.user.id;
  const target = req.path === "/quick" ? req.body?.profile_id : req.body?.targetUserId;
  if (typeof target !== "string" || !target || target.length > 255 || target === userId) {
    return res.status(400).json({ error: "Choose another member." });
  }

  try {
    const result = await db.withTransaction(async q => {
      await lockPair(q, userId, target);
      const other = (await q(
        `SELECT id, name, photos, birthdate, bio, gender, looking_for, interests, is_online, ${publicKeysSql("p.id")} AS public_keys
         FROM profiles p WHERE id = $1 AND ${visibleTo("$2", "p")} AND ${canConnect("$2", "p.id")}`,
        [target, userId]
      )).rows[0];
      if (!other) return { status: 404, data: { error: "That profile is not available" } };

      const [a, b] = [userId, target].sort();
      let match = (await q("SELECT * FROM matches WHERE user_a = $1 AND user_b = $2", [a, b])).rows[0];
      if (!match) {
        if (!(await isEligibleMember(target, q))) return { status: 404, data: { error: "That profile is not available" } };
        if (!(await hasMutualLike(q, userId, target))) {
          return { status: 403, data: { error: "You can only start a chat once you've both liked each other" } };
        }
        const inserted = await q(
          `INSERT INTO matches (id, user_a, user_b, expires_at)
           VALUES ($1, $2, $3, now() + interval '1 day')
           ON CONFLICT (user_a, user_b) DO NOTHING RETURNING *`,
          ["match_" + crypto.randomUUID(), a, b]
        );
        match = inserted.rows[0] ?? (await q("SELECT * FROM matches WHERE user_a = $1 AND user_b = $2", [a, b])).rows[0];
      }
      return { status: 200, data: { ...match, other_user: other } };
    });
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.error("Create quick match error:", err);
    res.status(500).json({ error: "Internal server error creating match" });
  }
}
router.post("/", authenticateToken, requireEligible, quickMatch);
router.post("/quick", authenticateToken, requireEligible, quickMatch);
router.delete("/:matchId", authenticateToken, requireEligible, unmatch);

// Route: Get one page of messages for a match, oldest-first.
//   ?limit=N      page size (default 50, max 100)
//   ?before=<id>  only messages older than this id (load older history)
// Without `before` it returns the most recent page.
router.get("/:matchId/messages", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const userId = req.user.id;

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const before = req.query.before !== undefined ? parseInt(req.query.before, 10) : null;
  if (req.query.before !== undefined && (!Number.isInteger(before) || before < 1)) {
    return res.status(400).json({ error: "before must be a positive message id" });
  }

  try {
    if (!(await findMatch(db.query, matchId, userId))) {
      return res.status(403).json({ error: "Access denied to this match thread" });
    }

    const result = await db.query(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE match_id = $1 AND ($2::int IS NULL OR id < $2)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY id DESC
         LIMIT $3
       ) page ORDER BY id ASC`,
      [matchId, before, limit]
    );

    res.status(200).json(result.rows);
  } catch (err) {
    logger.error("Get messages error:", err);
    res.status(500).json({ error: "Internal server error fetching messages" });
  }
});

// Route: Post a new message.
// `client_id` (a UUID generated on the device) makes the call idempotent: retrying
// a send that already reached the server returns the stored message instead of
// creating a duplicate.
// `encrypted: true` means `body` is an envelope this server cannot open (see messageEnvelope.js). An encrypted
// photo message names its upload in `media_id`, because the server cannot read it from the body.
router.post("/:matchId/messages", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const { kind, client_id, media_id } = req.body;
  const encrypted = req.body.encrypted === true;
  const userId = req.user.id;
  const body = typeof req.body.body === "string" ? req.body.body.trim() : "";

  if (!body) {
    return res.status(400).json({ error: "Message body is required" });
  }
  if (body.length > (encrypted ? maxEnvelopeLength(MAX_MESSAGE_LENGTH) : MAX_MESSAGE_LENGTH)) {
    return res.status(400).json({ error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer` });
  }
  const messageKind = kind || "text";
  if (!MESSAGE_KINDS.has(messageKind)) {
    return res.status(400).json({ error: "Invalid message kind" });
  }
  if (client_id !== undefined && client_id !== null && !(typeof client_id === "string" && UUID_RE.test(client_id))) {
    return res.status(400).json({ error: "client_id must be a UUID" });
  }
  if (encrypted && !client_id) {
    return res.status(400).json({ error: "An encrypted message needs a client_id" });
  }

  try {
    const outcome = await db.withTransaction(async q => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) {
        return { status: 403, data: { error: "Access denied to this match thread" } };
      }
      // A member who is suspended, banned, deleted or not eligible any more cannot receive messages either.
      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      if (!(await isEligibleMember(otherId, q))) {
        return { status: 403, data: { error: "This conversation is not available.", code: "unavailable" } };
      }

      const refused = await refuseContent(q, { text: body, encrypted, senderId: userId, recipientId: otherId });
      if (refused) return refused;

      let mediaId = null;
      let expiresAt = null;
      if (messageKind === "image") {
        const photoId = encrypted ? media_id : body.startsWith("/api/media/") ? body.slice(11) : null;
        if (typeof photoId !== "string" || !UUID_RE.test(photoId)) return { status: 400, data: { error: "Upload your chat photo first." } };
        const photo = await q("SELECT id, expires_at FROM ephemeral_media WHERE id = $1 AND owner_id = $2 AND match_id = $3 AND purpose = 'chat' AND media_type = 'image' AND (content_type = $4) = $5 AND expires_at > NOW()", [photoId, userId, matchId, ENCRYPTED_MEDIA, encrypted]);
        if (!photo.rows.length) return { status: 400, data: { error: "Photo is unavailable or expired. Upload it again." } };
        mediaId = photo.rows[0].id;
        expiresAt = photo.rows[0].expires_at;
      }
      const result = await q(
        `INSERT INTO messages (match_id, sender_id, body, kind, client_id, media_id, expires_at, encrypted)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (client_id) DO NOTHING
         RETURNING *`,
        [matchId, userId, body, messageKind, client_id || null, mediaId, expiresAt, encrypted]
      );

      if (result.rows.length === 0) {
        // Retry of a message we already stored: hand back the original
        const existing = await q("SELECT * FROM messages WHERE client_id = $1", [client_id]);
        const original = existing.rows[0];
        if (!original || original.sender_id !== userId || original.match_id !== matchId) {
          return { status: 409, data: { error: "client_id already used" } };
        }
        return { status: 200, data: original };
      }

      return { status: 201, data: result.rows[0], match };
    });
    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "new_message", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Post message error:", err);
    res.status(500).json({ error: "Internal server error posting message" });
  }
});

// Route: Mark messages as read up to (and including) a message id.
// Read pointers only move forward. The other participant is told so it can show "Seen".
router.post("/:matchId/read", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const userId = req.user.id;
  const requested = Number(req.body.last_read_message_id);

  if (!Number.isInteger(requested) || requested < 0) {
    return res.status(400).json({ error: "last_read_message_id must be a non-negative integer" });
  }

  try {
    const outcome = await db.withTransaction(async q => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) {
        return { status: 403, data: { error: "Access denied to this match thread" } };
      }

      // Never point past the newest message in this thread
      const maxResult = await q("SELECT COALESCE(MAX(id), 0) AS max_id FROM messages WHERE match_id = $1", [matchId]);
      const target = Math.min(requested, Number(maxResult.rows[0].max_id));

      const upsert = await q(
        `INSERT INTO match_reads (match_id, user_id, last_read_message_id, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (match_id, user_id) DO UPDATE
           SET last_read_message_id = GREATEST(match_reads.last_read_message_id, EXCLUDED.last_read_message_id),
               updated_at = NOW()
         RETURNING last_read_message_id`,
        [matchId, userId, target]
      );

      return { status: 200, data: { match_id: matchId, last_read_message_id: upsert.rows[0].last_read_message_id }, match };
    });
    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "messages_read", { ...outcome.data, user_id: userId });
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Mark read error:", err);
    res.status(500).json({ error: "Internal server error marking messages read" });
  }
});

module.exports = router;
