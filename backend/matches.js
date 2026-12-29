const express = require("express");
const crypto = require("crypto");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { emitToMatch, emitToUsers } = require("./realtime");
const eligibility = require("./eligibility");
const { requireEligible } = eligibility;
const { activeMatch, canConnect, findMatch, lockPair } = require("./memberSafety");
const { visibleTo } = require("./demoAudience");
const { ENCRYPTED_MEDIA } = require("./media");
const { unmatch } = require("./safetyRoutes");
const { publicKeysSql, refuseContent } = require("./encryptionKeys");
const { maxEnvelopeLength } = require("./messageEnvelope");
const { toPublicProfile, AGE_YEARS } = require("./profiles");
const { enqueueNotification } = require("./notifications/service");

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
const MESSAGE_KINDS = new Set(["text", "image", "voice", "location"]);
const ALLOWED_REACTIONS = new Set(["❤️", "😂", "👍", "🔥", "😮", "😢", "🎉", "🙏"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getEditWindowMs() {
  const mins = parseInt(process.env.MESSAGE_EDIT_WINDOW_MINUTES, 10);
  return (Number.isInteger(mins) && mins >= 1 ? mins : 15) * 60 * 1000;
}

function parseMessageId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id >= 1 && id <= 2147483647 ? id : null;
}

function serializeMessage(row) {
  if (!row) return row;
  return row.is_voice ? { ...row, kind: "voice" } : row;
}

const REACTIONS_SQL = `COALESCE(
  (SELECT json_agg(json_build_object('user_id', r.user_id, 'emoji', r.emoji, 'updated_at', r.updated_at) ORDER BY r.updated_at ASC)
   FROM message_reactions r WHERE r.message_id = m.id),
  '[]'::json
) AS reactions`;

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
                'age', ${AGE_YEARS},
                'bio', p.bio,
                'gender', p.gender,
                'looking_for', p.looking_for,
                'interests', p.interests,
                'is_online', CASE WHEN COALESCE((p.privacy_settings->>'show_online_status')::boolean, true) THEN p.is_online ELSE false END,
                'city', CASE WHEN COALESCE((p.privacy_settings->>'show_city')::boolean, true) THEN p.city ELSE NULL END,
                'public_keys', ${publicKeysSql("p.id")}
              ) AS other_user,
              lm.last_message,
              COALESCE(uc.unread, 0)::int AS unread_count,
              CASE WHEN COALESCE((p.privacy_settings->>'read_receipts')::boolean, true)
                   THEN COALESCE(other_read.last_read_message_id, 0)
                   ELSE 0
              END AS other_last_read_message_id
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

    res.status(200).json(result.rows.map((row) => ({ ...row, last_message: serializeMessage(row.last_message), other_user: toPublicProfile(row.other_user) })));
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
        `SELECT id, name, photos, ${AGE_YEARS} AS age, bio, gender, looking_for, interests, is_online, city, privacy_settings, ${publicKeysSql("p.id")} AS public_keys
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
      return { status: 200, data: { ...match, other_user: toPublicProfile(other) } };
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
      `SELECT page.*, ${REACTIONS_SQL.replace(/m\.id/g, "page.id")}
       FROM (
         SELECT * FROM messages
         WHERE match_id = $1 AND ($2::int IS NULL OR id < $2)
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY id DESC
         LIMIT $3
       ) page ORDER BY page.id ASC`,
      [matchId, before, limit]
    );

    res.status(200).json(result.rows.map(serializeMessage));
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
  const { kind, client_id, media_id, voice_note_id, reply_to_message_id } = req.body;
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
  if (messageKind === "voice" && !encrypted) {
    return res.status(400).json({ code: "encryption_required", error: "Voice messages must be end-to-end encrypted." });
  }
  if (client_id !== undefined && client_id !== null && !(typeof client_id === "string" && UUID_RE.test(client_id))) {
    return res.status(400).json({ error: "client_id must be a UUID" });
  }
  if (encrypted && !client_id) {
    return res.status(400).json({ error: "An encrypted message needs a client_id" });
  }
  let replyToId = null;
  if (reply_to_message_id !== undefined && reply_to_message_id !== null) {
    replyToId = parseMessageId(reply_to_message_id);
    if (!replyToId) return res.status(400).json({ code: "invalid_reply_target", error: "reply_to_message_id must be a positive message id" });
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

      if (replyToId !== null) {
        const ref = await q("SELECT id FROM messages WHERE id = $1 AND match_id = $2", [replyToId, matchId]);
        if (ref.rows.length === 0) {
          return { status: 400, data: { code: "invalid_reply_target", error: "Referenced message is not in this conversation." } };
        }
      }

      const refused = await refuseContent(q, { text: body, encrypted, senderId: userId, recipientId: otherId });
      if (refused) return refused;

      let mediaId = null;
      let voiceNoteId = null;
      let voiceDurationMs = null;
      let expiresAt = null;
      if (messageKind === "image") {
        const photoId = encrypted ? media_id : body.startsWith("/api/media/") ? body.slice(11) : null;
        if (typeof photoId !== "string" || !UUID_RE.test(photoId)) return { status: 400, data: { error: "Upload your chat photo first." } };
        const photo = await q("SELECT id, expires_at FROM ephemeral_media WHERE id = $1 AND owner_id = $2 AND match_id = $3 AND purpose = 'chat' AND media_type = 'image' AND (content_type = $4) = $5 AND expires_at > NOW()", [photoId, userId, matchId, ENCRYPTED_MEDIA, encrypted]);
        if (!photo.rows.length) return { status: 400, data: { error: "Photo is unavailable or expired. Upload it again." } };
        mediaId = photo.rows[0].id;
        expiresAt = photo.rows[0].expires_at;
      } else if (messageKind === "voice") {
        if (typeof voice_note_id !== "string" || !UUID_RE.test(voice_note_id)) {
          return { status: 400, data: { error: "Upload your encrypted voice note first." } };
        }
        const voice = await q(
          `SELECT id, duration_ms, expires_at FROM encrypted_voice_notes
           WHERE id = $1 AND owner_id = $2 AND match_id = $3 AND expires_at > NOW()`,
          [voice_note_id, userId, matchId]
        );
        if (!voice.rows.length) {
          return { status: 400, data: { code: "voice_unavailable", error: "Voice note is unavailable or expired. Record it again." } };
        }
        voiceNoteId = voice.rows[0].id;
        voiceDurationMs = voice.rows[0].duration_ms;
        expiresAt = voice.rows[0].expires_at;
      }
      const dbKind = messageKind === "voice" ? "text" : messageKind;
      const isVoice = messageKind === "voice";
      const result = await q(
        `INSERT INTO messages (match_id, sender_id, body, kind, client_id, media_id, voice_note_id, voice_duration_ms, is_voice, expires_at, encrypted, reply_to_message_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (client_id) DO NOTHING
         RETURNING *`,
        [matchId, userId, body, dbKind, client_id || null, mediaId, voiceNoteId, voiceDurationMs, isVoice, expiresAt, encrypted, replyToId]
      );

      if (result.rows.length === 0) {
        // Retry of a message we already stored: hand back the original (with current reactions)
        const existing = await q(
          `SELECT m.*, ${REACTIONS_SQL} FROM messages m WHERE m.client_id = $1`,
          [client_id]
        );
        const original = existing.rows[0];
        if (!original || original.sender_id !== userId || original.match_id !== matchId) {
          return { status: 409, data: { error: "client_id already used" } };
        }
        return { status: 200, data: serializeMessage(original) };
      }

      const savedMsg = serializeMessage({ ...result.rows[0], reactions: [] });
      const notif = await enqueueNotification(q, {
        userId: otherId,
        type: "new_message",
        actorId: userId,
        actorName: req.account?.name || null,
        entityId: String(savedMsg.id),
        deepLink: `/chat-thread?matchId=${encodeURIComponent(matchId)}`,
        dedupeKey: `msg:${savedMsg.id}`,
        messageKind,
        metadata: { match_id: matchId, message_id: savedMsg.id },
      });

      return { status: 201, data: savedMsg, match, notif, otherId };
    });
    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "new_message", outcome.data);
    if (outcome.notif && outcome.otherId) emitToUsers(req.app.get("socketio"), [outcome.otherId], "notification_created", outcome.notif);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Post message error:", err);
    res.status(500).json({ error: "Internal server error posting message" });
  }
});

// Route: Edit a sent text message (sender-only, within edit window, versioned E2EE context).
router.patch("/:matchId/messages/:messageId", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  const encrypted = req.body?.encrypted === true;
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  const expectedVersion = req.body?.expected_version;

  if (!messageId) return res.status(400).json({ error: "Invalid message id" });
  if (!body) return res.status(400).json({ error: "Message body is required" });
  if (body.length > (encrypted ? maxEnvelopeLength(MAX_MESSAGE_LENGTH) : MAX_MESSAGE_LENGTH)) {
    return res.status(400).json({ error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer` });
  }
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
    return res.status(400).json({ error: "expected_version must be a non-negative integer" });
  }

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      if (!(await isEligibleMember(otherId, q))) {
        return { status: 403, data: { error: "This conversation is not available.", code: "unavailable" } };
      }

      const existing = (await q("SELECT * FROM messages WHERE id = $1 AND match_id = $2 FOR UPDATE", [messageId, matchId])).rows[0];
      if (!existing) return { status: 404, data: { error: "Message not found" } };
      if (existing.sender_id !== userId) return { status: 403, data: { code: "not_sender", error: "You can only edit your own messages." } };
      if (existing.deleted_at) return { status: 410, data: { code: "message_deleted", error: "Deleted messages cannot be edited." } };
      if (existing.kind !== "text" || existing.is_voice) return { status: 400, data: { code: "not_editable", error: "Only text messages can be edited." } };
      if (Date.now() - new Date(existing.created_at).getTime() > getEditWindowMs()) {
        return { status: 403, data: { code: "edit_window_expired", error: "This message can no longer be edited." } };
      }
      if (expectedVersion !== undefined && expectedVersion !== existing.edit_version) {
        return {
          status: 409,
          data: { code: "version_conflict", error: "This message was edited elsewhere. Refresh and try again.", current_version: existing.edit_version },
        };
      }
      if (encrypted && !existing.client_id) {
        return { status: 400, data: { error: "Encrypted edits require a message client_id." } };
      }

      const refused = await refuseContent(q, { text: body, encrypted, senderId: userId, recipientId: otherId });
      if (refused) return refused;

      const updated = (
        await q(
          `UPDATE messages m
           SET body = $3, encrypted = $4, edit_version = m.edit_version + 1, edited_at = NOW()
           WHERE m.id = $1 AND m.match_id = $2
           RETURNING m.*, ${REACTIONS_SQL}`,
          [messageId, matchId, body, encrypted]
        )
      ).rows[0];
      return { status: 200, data: serializeMessage(updated), match };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_updated", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Edit message error:", err);
    res.status(500).json({ error: "Internal server error editing message" });
  }
});

// Route: Delete a sent message (irreversible server tombstone, sender-only, idempotent).
// Note: Cannot remove screenshots or local copies previously saved by a recipient.
router.delete("/:matchId/messages/:messageId", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  if (!messageId) return res.status(400).json({ error: "Invalid message id" });

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const existing = (await q("SELECT * FROM messages WHERE id = $1 AND match_id = $2 FOR UPDATE", [messageId, matchId])).rows[0];
      if (!existing) return { status: 404, data: { error: "Message not found" } };
      if (existing.sender_id !== userId) return { status: 403, data: { code: "not_sender", error: "You can only delete your own messages." } };

      if (existing.deleted_at) {
        return {
          status: 200,
          data: { match_id: matchId, message_id: existing.id, deleted_at: existing.deleted_at, deleted_by: existing.deleted_by },
        };
      }

      await q("DELETE FROM message_reactions WHERE message_id = $1", [messageId]);

      const updated = (
        await q(
          `UPDATE messages
           SET body = '', encrypted = false, media_id = NULL, voice_note_id = NULL, deleted_at = NOW(), deleted_by = $3,
               pinned_at = NULL, pinned_by = NULL
           WHERE id = $1 AND match_id = $2
           RETURNING id, match_id, deleted_at, deleted_by`,
          [messageId, matchId, userId]
        )
      ).rows[0];

      if (existing.media_id) {
        await q("DELETE FROM ephemeral_media WHERE id = $1 AND owner_id = $2", [existing.media_id, userId]);
      }
      if (existing.voice_note_id) {
        await q("DELETE FROM encrypted_voice_notes WHERE id = $1 AND owner_id = $2", [existing.voice_note_id, userId]);
      }

      return {
        status: 200,
        data: { match_id: updated.match_id, message_id: updated.id, deleted_at: updated.deleted_at, deleted_by: updated.deleted_by },
        match,
      };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_deleted", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Delete message error:", err);
    res.status(500).json({ error: "Internal server error deleting message" });
  }
});

// Route: Add or change a reaction on a message (retry-safe idempotent upsert).
router.put("/:matchId/messages/:messageId/reaction", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  const emoji = typeof req.body?.emoji === "string" ? req.body.emoji.trim() : "";

  if (!messageId) return res.status(400).json({ error: "Invalid message id" });
  if (!ALLOWED_REACTIONS.has(emoji)) {
    return res.status(400).json({ code: "invalid_reaction", error: "Choose a supported reaction emoji." });
  }

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      if (!(await isEligibleMember(otherId, q))) {
        return { status: 403, data: { error: "This conversation is not available.", code: "unavailable" } };
      }

      const msg = (await q("SELECT id, deleted_at, expires_at FROM messages WHERE id = $1 AND match_id = $2", [messageId, matchId])).rows[0];
      if (!msg) return { status: 404, data: { error: "Message not found" } };
      if (msg.deleted_at) return { status: 410, data: { code: "message_deleted", error: "Cannot react to a deleted message." } };
      if (msg.expires_at && new Date(msg.expires_at).getTime() <= Date.now()) {
        return { status: 410, data: { code: "message_expired", error: "Cannot react to an expired message." } };
      }

      const saved = (
        await q(
          `INSERT INTO message_reactions (message_id, match_id, user_id, emoji, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (message_id, user_id)
           DO UPDATE SET emoji = EXCLUDED.emoji, updated_at = NOW()
           RETURNING message_id, match_id, user_id, emoji, updated_at`,
          [messageId, matchId, userId, emoji]
        )
      ).rows[0];

      return { status: 200, data: { ...saved, action: "set" }, match };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_reaction", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Set reaction error:", err);
    res.status(500).json({ error: "Internal server error updating reaction" });
  }
});

// Route: Remove the caller's reaction from a message (idempotent).
router.delete("/:matchId/messages/:messageId/reaction", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  if (!messageId) return res.status(400).json({ error: "Invalid message id" });

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const msg = (await q("SELECT id FROM messages WHERE id = $1 AND match_id = $2", [messageId, matchId])).rows[0];
      if (!msg) return { status: 404, data: { error: "Message not found" } };

      const removed = await q(
        "DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 RETURNING emoji",
        [messageId, userId]
      );
      const payload = { match_id: matchId, message_id: messageId, user_id: userId, emoji: null, action: "removed" };
      return { status: 200, data: payload, match: removed.rowCount ? match : null };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_reaction", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Delete reaction error:", err);
    res.status(500).json({ error: "Internal server error removing reaction" });
  }
});

// Route: Pin a message in a match thread (1 active pin per thread; either active participant).
router.post("/:matchId/messages/:messageId/pin", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  if (!messageId) return res.status(400).json({ error: "Invalid message id" });

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const otherId = match.user_a === userId ? match.user_b : match.user_a;
      if (!(await isEligibleMember(otherId, q))) {
        return { status: 403, data: { error: "This conversation is not available.", code: "unavailable" } };
      }

      const msg = (await q("SELECT id, deleted_at, expires_at FROM messages WHERE id = $1 AND match_id = $2 FOR UPDATE", [messageId, matchId])).rows[0];
      if (!msg) return { status: 404, data: { error: "Message not found" } };
      if (msg.deleted_at) return { status: 410, data: { code: "message_deleted", error: "Cannot pin a deleted message." } };
      if (msg.expires_at && new Date(msg.expires_at).getTime() <= Date.now()) {
        return { status: 410, data: { code: "message_expired", error: "Cannot pin an expired message." } };
      }

      await q("UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE match_id = $1 AND pinned_at IS NOT NULL AND id != $2", [matchId, messageId]);
      const pinned = (
        await q(
          "UPDATE messages SET pinned_at = NOW(), pinned_by = $3 WHERE id = $1 AND match_id = $2 RETURNING id, match_id, pinned_at, pinned_by",
          [messageId, matchId, userId]
        )
      ).rows[0];

      return {
        status: 200,
        data: { match_id: pinned.match_id, message_id: pinned.id, pinned_at: pinned.pinned_at, pinned_by: pinned.pinned_by },
        match,
      };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_pinned", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Pin message error:", err);
    res.status(500).json({ error: "Internal server error pinning message" });
  }
});

// Route: Unpin a pinned message in a match thread (idempotent).
router.delete("/:matchId/messages/:messageId/pin", authenticateToken, requireEligible, async (req, res) => {
  const { matchId } = req.params;
  const messageId = parseMessageId(req.params.messageId);
  const userId = req.user.id;
  if (!messageId) return res.status(400).json({ error: "Invalid message id" });

  try {
    const outcome = await db.withTransaction(async (q) => {
      const match = await findMatch(q, matchId, userId, { lock: true });
      if (!match) return { status: 403, data: { error: "Access denied to this match thread" } };

      const msg = (await q("SELECT id, pinned_at FROM messages WHERE id = $1 AND match_id = $2 FOR UPDATE", [messageId, matchId])).rows[0];
      if (!msg) return { status: 404, data: { error: "Message not found" } };

      await q("UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = $1 AND match_id = $2", [messageId, matchId]);
      const payload = { match_id: matchId, message_id: messageId, pinned_at: null, pinned_by: null };
      return { status: 200, data: payload, match: msg.pinned_at ? match : null };
    });

    if (outcome.match) emitToMatch(req.app.get("socketio"), outcome.match, "message_pinned", outcome.data);
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Unpin message error:", err);
    res.status(500).json({ error: "Internal server error unpinning message" });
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
    if (outcome.match) {
      const shareReceipts = req.account?.privacy_settings?.read_receipts !== false;
      const targets = shareReceipts ? [outcome.match.user_a, outcome.match.user_b] : [userId];
      emitToUsers(req.app.get("socketio"), targets, "messages_read", { ...outcome.data, user_id: userId });
    }
    res.status(outcome.status).json(outcome.data);
  } catch (err) {
    logger.error("Mark read error:", err);
    res.status(500).json({ error: "Internal server error marking messages read" });
  }
});

router.ALLOWED_REACTIONS = ALLOWED_REACTIONS;
module.exports = router;
