const express = require("express");
const crypto = require("crypto");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const { emitToMatch, emitToUsers } = require("./realtime");
const eligibility = require("./eligibility");

const { visibleTo } = require("./demoAudience");
const { canConnect, lockPair } = require("./memberSafety");
const { publicKeysSql, refuseContent } = require("./encryptionKeys");
const { maxEnvelopeLength } = require("./messageEnvelope");
const { toPublicProfile, AGE_YEARS } = require("./profiles");
const { recordServerOutcome } = require("./recommendationEvents");
const { maybeRecordSwipeBurst } = require("./safety/riskEngine");
const { enqueueNotification } = require("./notifications/service");

const router = express.Router();

function generateMatchId() {
  return "match_" + crypto.randomUUID();
}

const DIRECTIONS = new Set(["like", "pass", "super"]);
const MAX_SWIPE_MESSAGE_LENGTH = 500;

// Pure input check, so it can be tested without a database.
function validateSwipe(body, swiperId) {
  const swipeeId = typeof body?.swipee_id === "string" ? body.swipee_id.trim() : "";
  const direction = body?.direction;
  if (!swipeeId || !direction) return { error: "Swipee ID and direction are required" };
  if (!DIRECTIONS.has(direction)) return { error: "direction must be like, pass or super" };
  if (swipeeId === swiperId) return { error: "You cannot swipe on yourself" };
  let message = null;
  const encrypted = body.encrypted === true;
  if (body.message !== undefined && body.message !== null) {
    if (typeof body.message !== "string") return { error: "message must be text" };
    message = body.message.trim() || null;
    if (message && message.length > (encrypted ? maxEnvelopeLength(MAX_SWIPE_MESSAGE_LENGTH) : MAX_SWIPE_MESSAGE_LENGTH)) {
      return { error: `message must be ${MAX_SWIPE_MESSAGE_LENGTH} characters or fewer` };
    }
  }
  return { swipeeId, direction, message, encrypted: encrypted && !!message };
}

// Route: Record a swipe (like/pass/super). The swipe, the match and the opening
// messages are written in ONE transaction, so a failure cannot leave half a match behind.
router.post("/", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const swiper_id = req.user.id;
  const input = validateSwipe(req.body, swiper_id);
  if (input.error) return res.status(400).json({ error: input.error });
  const { swipeeId: swipee_id, direction, message, encrypted } = input;

  try {
    const outcome = await db.withTransaction(async (q) => {
      // Only eligible members can be swiped on; anyone else (incomplete, underage, suspended, unknown)
      // looks exactly like a profile that does not exist.
      await lockPair(q, swiper_id, swipee_id);
      const target = await q(`SELECT 1 FROM profiles p WHERE p.id = $1 AND ${visibleTo("$2", "p")} AND ${eligibility.candidateSql("p")} AND ${canConnect("$2", "p.id")}`, [swipee_id, swiper_id]);
      if (target.rows.length === 0) return { unavailable: true };
      if (message) {
        const refused = await refuseContent(q, { text: message, encrypted, senderId: swiper_id, recipientId: swipee_id });
        if (refused) return { refused };
      }

      const saved = await q(
        `INSERT INTO swipes (swiper_id, swipee_id, direction, message, encrypted)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (swiper_id, swipee_id)
         DO UPDATE SET direction = EXCLUDED.direction, message = EXCLUDED.message, encrypted = EXCLUDED.encrypted
         RETURNING (xmax = 0) AS is_new`, // xmax is 0 only on a row this statement inserted
        [swiper_id, swipee_id, direction, message, encrypted]
      );

      // Authoritative recommendation outcome telemetry (consent-aware, demo-separated, zero message content)
      await recordServerOutcome(q, {
        actorId: swiper_id,
        candidateId: swipee_id,
        eventType: direction,
        recommendationVersion: req.body?.recommendation_version,
        rankPosition: req.body?.rank_position,
        compatibilityScore: req.body?.compatibility_score,
        isDemo: Boolean(req.account?.is_demo),
      });

      if (!req.account?.is_demo) {
        await maybeRecordSwipeBurst(q, swiper_id);
      }

      if (direction !== "like" && direction !== "super") return { activeMatch: null };

      const theirs = await q(
        "SELECT direction, message, encrypted FROM swipes WHERE swiper_id = $1 AND swipee_id = $2",
        [swipee_id, swiper_id]
      );
      // Announce a like only the first time, and only to someone who has not swiped yet: exactly the likes
      // their Likes You list shows. Otherwise swiping again and again would send a notification each time.
      if (theirs.rows.length === 0) {
        let likeNotif = null;
        if (saved.rows[0].is_new) {
          likeNotif = await enqueueNotification(q, {
            userId: swipee_id,
            type: "new_like",
            actorId: swiper_id,
            entityId: swiper_id,
            deepLink: "/(tabs)/likes",
            dedupeKey: `like:${swiper_id}:${swipee_id}`,
          });
        }
        return { activeMatch: null, announceLike: saved.rows[0].is_new, notifs: likeNotif ? [{ userId: swipee_id, notif: likeNotif }] : [] };
      }
      if (theirs.rows[0].direction === "pass") return { activeMatch: null };

      // Sort user_a and user_b to ensure clean keys
      const user_a = swiper_id < swipee_id ? swiper_id : swipee_id;
      const user_b = swiper_id < swipee_id ? swipee_id : swiper_id;

      // ON CONFLICT makes concurrent mutual swipes create exactly one match
      const inserted = await q(
        `INSERT INTO matches (id, user_a, user_b, expires_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_a, user_b) DO NOTHING
         RETURNING *`,
        [generateMatchId(), user_a, user_b, new Date(Date.now() + 24 * 60 * 60 * 1000)]
      );
      if (inserted.rows.length === 0) return { activeMatch: null }; // already matched

      const match = inserted.rows[0];
      await recordServerOutcome(q, {
        actorId: swiper_id,
        candidateId: swipee_id,
        eventType: "mutual_match",
        recommendationVersion: req.body?.recommendation_version,
        rankPosition: req.body?.rank_position,
        compatibilityScore: req.body?.compatibility_score,
        isDemo: Boolean(req.account?.is_demo),
        eventKey: `match:${match.id}:${swiper_id}`,
      });
      await recordServerOutcome(q, {
        actorId: swipee_id,
        candidateId: swiper_id,
        eventType: "mutual_match",
        recommendationVersion: req.body?.recommendation_version,
        isDemo: Boolean(req.account?.is_demo),
        eventKey: `match:${match.id}:${swipee_id}`,
      });
      // The fictional Ivy showcase shares her sample album only with a mutual match.
      await q(
        `INSERT INTO private_photo_shares (match_id, owner_id)
         SELECT $1, p.id FROM profiles p
         WHERE p.id = $2 AND p.is_demo AND p.demo_room_id IS NOT NULL
           AND p.id = 'demo-' || p.demo_room_id::text || '-showcase-ivy'
           AND EXISTS (SELECT 1 FROM private_photos f WHERE f.owner_id = p.id AND f.deleted_at IS NULL)
         ON CONFLICT DO NOTHING`,
        [match.id, swipee_id]
      );
      const other = await q(
        `SELECT id, name, photos, ${AGE_YEARS} AS age, bio, is_online, city, privacy_settings, ${publicKeysSql("p.id")} AS public_keys FROM profiles p WHERE id = $1`,
        [swipee_id]
      );

      // Opening messages from the swipe notes, the older note first
      if (theirs.rows[0].message) {
        await q("INSERT INTO messages (match_id, sender_id, body, encrypted) VALUES ($1, $2, $3, $4)", [match.id, swipee_id, theirs.rows[0].message, theirs.rows[0].encrypted]);
      }
      if (message) {
        await q("INSERT INTO messages (match_id, sender_id, body, encrypted) VALUES ($1, $2, $3, $4)", [match.id, swiper_id, message, encrypted]);
      }

      const [nSwiper, nSwipee] = await Promise.all([
        enqueueNotification(q, {
          userId: swiper_id,
          type: "new_match",
          actorId: swipee_id,
          actorName: other.rows[0]?.name || null,
          entityId: match.id,
          deepLink: `/chat-thread?matchId=${encodeURIComponent(match.id)}`,
          dedupeKey: `match:${match.id}:${swiper_id}`,
          metadata: { match_id: match.id },
        }),
        enqueueNotification(q, {
          userId: swipee_id,
          type: "new_match",
          actorId: swiper_id,
          actorName: req.account?.name || null,
          entityId: match.id,
          deepLink: `/chat-thread?matchId=${encodeURIComponent(match.id)}`,
          dedupeKey: `match:${match.id}:${swipee_id}`,
          metadata: { match_id: match.id },
        }),
      ]);
      const notifs = [];
      if (nSwiper) notifs.push({ userId: swiper_id, notif: nSwiper });
      if (nSwipee) notifs.push({ userId: swipee_id, notif: nSwipee });

      return { match, activeMatch: other.rows.length ? { match, profile: toPublicProfile(other.rows[0]) } : null, notifs };
    });

    if (outcome.refused) return res.status(outcome.refused.status).json(outcome.refused.data);
    if (outcome.unavailable) return res.status(404).json({ error: "That profile no longer exists" });

    // Tell both people only after the transaction committed
    const io = req.app.get("socketio");
    if (outcome.match) {
      emitToMatch(io, outcome.match, "match_created", { match_id: outcome.match.id });
    } else if (outcome.announceLike) {
      emitToUsers(io, [swipee_id], "like_received", {
        from_user_id: swiper_id,
        direction,
      });
    }
    for (const item of outcome.notifs || []) {
      emitToUsers(io, [item.userId], "notification_created", item.notif);
    }

    res.status(200).json({ success: true, activeMatch: outcome.activeMatch });
  } catch (err) {
    if (err.code === "23503") {
      return res.status(404).json({ error: "That profile no longer exists" });
    }
    logger.error("record swipe failed", err);
    res.status(500).json({ error: "Internal server error recording swipe" });
  }
});

// Route: Reset swipes (equivalent to start over)
router.post("/reset", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const userId = req.user.id;
  try {
    await db.query("DELETE FROM swipes WHERE swiper_id = $1", [userId]);
    res.status(200).json({ success: true });
  } catch (err) {
    logger.error("reset swipes failed", err);
    res.status(500).json({ error: "Internal server error resetting swipes" });
  }
});

router.validateSwipe = validateSwipe;
module.exports = router;
