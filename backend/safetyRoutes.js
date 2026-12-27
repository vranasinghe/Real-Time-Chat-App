const express = require("express");
const { randomUUID } = require("node:crypto");
const db = require("./db");
const { authenticateToken } = require("./auth");
const eligibility = require("./eligibility");
const logger = require("./logger");
const { visibleTo } = require("./demoAudience");
const { lockSharedPhoto } = require("./privatePhotos");
const { findMatch, lockPair, notifyRemoval, pairMatches } = require("./memberSafety");
const { messageContext, noteContext, openWithMessageKey } = require("./messageEnvelope");

const router = express.Router();
const reasons = new Set(["harassment", "scam", "impersonation", "inappropriate", "underage", "other"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 255;
const unavailable = res => res.status(404).json({ error: "That profile or conversation is unavailable." });
const readOnlyDemo = res => res.status(403).json({ error: "Demo personas keep their pre-matched connection. Sign up to block or unmatch." });

router.post("/blocks", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const actor = req.user.id;
  const target = req.body?.userId;
  if (!validId(target) || target === actor) return res.status(400).json({ error: "Choose another member to block." });
  if (req.account.is_demo) return readOnlyDemo(res);
  try {
    const result = await db.withTransaction(async q => {
      await lockPair(q, actor, target);
      const visible = await q("SELECT 1 FROM profiles WHERE id = $1 AND is_demo = false", [target]);
      if (!visible.rowCount) return null;
      // Lock the match before recording a block so in-flight writes finish first.
      const match = await q(`UPDATE matches m SET ended_at = COALESCE(m.ended_at, now())
        WHERE ${pairMatches("m", "$1", "$2")} RETURNING m.id`, [actor, target]);
      const block = await q(`INSERT INTO user_blocks (blocker_id, blocked_id)
        VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING blocker_id`, [actor, target]);
      return { match: match.rows[0], changed: !!block.rowCount };
    });
    if (!result) return unavailable(res);
    if (result.changed) notifyRemoval(req.app.get("socketio"), result.match, actor, target);
    res.json({ match_id: result.match?.id ?? null });
  } catch (err) {
    logger.error("Block failed", err);
    res.status(500).json({ error: "Could not block this member." });
  }
});

// What is stored about a reported message. The server cannot read an encrypted one, so the reporter's app sends the key
// of that single message. The key is checked against what the sender actually sent, so the text cannot be made up.
// A report without a working key is still accepted: opened is false and the body stays locked.
function messageEvidence(message, messageKey, reporterId) {
  const { encrypted, ...evidence } = message;
  if (!encrypted) return evidence;
  // Only the note sent with a like has no client id.
  const context = message.client_id ? messageContext(message) : noteContext(message.sender_id, reporterId);
  const text = openWithMessageKey(message.body, messageKey, context);
  if (text === null) logger.warn("reported message could not be opened", { message: message.id });
  return { ...evidence, body: text ?? message.body, encrypted, opened: text !== null };
}

async function unmatch(req, res) {
  if (req.account.is_demo) return readOnlyDemo(res);
  const actor = req.user.id;
  try {
    const result = await db.withTransaction(async q => {
      const match = await findMatch(q, req.params.matchId, actor, { active: false });
      if (!match) return null;
      await lockPair(q, match.user_a, match.user_b);
      const changed = await q("UPDATE matches SET ended_at = now() WHERE id = $1 AND ended_at IS NULL RETURNING id", [match.id]);
      return { match, changed: !!changed.rowCount };
    });
    if (!result) return unavailable(res);
    const { match, changed } = result;
    if (changed) notifyRemoval(req.app.get("socketio"), match, match.user_a, match.user_b);
    res.sendStatus(204);
  } catch (err) {
    logger.error("Unmatch failed", err);
    res.status(500).json({ error: "Could not end this match." });
  }
}

router.post("/reports", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const actor = req.user.id;
  const { userId, matchId, messageId, privatePhotoId, messageKey, reason, details = "" } = req.body ?? {};
  if (!reasons.has(reason) || typeof details !== "string" || details.trim().length > 1000 ||
      (matchId != null ? !validId(matchId) : !validId(userId)) || userId === actor ||
      (messageId != null && (!matchId || !Number.isInteger(messageId) || messageId < 1 || messageId > 2147483647)) ||
      (privatePhotoId != null && (!matchId || typeof privatePhotoId !== "string" || !UUID.test(privatePhotoId)))) {
    return res.status(400).json({ error: "Choose a report reason and enter up to 1,000 characters." });
  }
  const description = details.trim();
  try {
    const result = await db.withTransaction(async q => {
      // Serialize duplicate and rate-limit checks for reports from this account.
      await q("SELECT id FROM profiles WHERE id = $1 FOR NO KEY UPDATE", [actor]);
      const match = matchId ? await findMatch(q, matchId, actor, { active: false }) : null;
      if (matchId && !match) return null;
      const target = match ? (match.user_a === actor ? match.user_b : match.user_a) : userId;
      if (userId && userId !== target) return null;
      const profile = (await q(`SELECT name, bio FROM profiles p WHERE id = $1 AND ${visibleTo("$2", "p")}
        AND ($3::boolean OR ${eligibility.candidateSql("p")})`, [target, actor, !!match])).rows[0];
      if (!profile) return null;
      const message = messageId == null ? null : (await q(`SELECT id, match_id, sender_id, client_id, body, kind, encrypted, created_at FROM messages
        WHERE id = $1 AND match_id = $2 AND sender_id = $3`, [messageId, match.id, target])).rows[0];
      if (messageId != null && !message) return null;
      // Locks the photo, so its owner cannot delete the evidence while the report is being saved.
      if (privatePhotoId != null && !(await lockSharedPhoto(q, privatePhotoId, actor, target))) return null;

      const params = [actor, target, matchId ?? null, messageId ?? null, reason, description, privatePhotoId ?? null];
      const existing = await q(`SELECT id FROM user_reports WHERE reporter_id = $1 AND reported_id = $2
        AND match_id IS NOT DISTINCT FROM $3 AND message_id IS NOT DISTINCT FROM $4
        AND reason = $5 AND details = $6 AND private_photo_id IS NOT DISTINCT FROM $7::uuid AND reviewed_at IS NULL`, params);
      if (existing.rowCount) return { id: existing.rows[0].id, duplicate: true };
      const count = await q("SELECT count(*)::int AS total FROM user_reports WHERE reporter_id = $1 AND created_at > now() - interval '1 day'", [actor]);
      if (count.rows[0].total >= 10) return { limited: true };

      const id = randomUUID();
      await q(`INSERT INTO user_reports (reporter_id, reported_id, match_id, message_id, reason, details, private_photo_id, id, evidence, is_demo, demo_room_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [...params, id, { profile, message: message && messageEvidence(message, messageKey, actor) }, !!req.account.is_demo, req.account.demo_room_id ?? null]);
      return { id };
    });
    if (!result) return unavailable(res);
    if (result.limited) return res.status(429).json({ error: "Daily report limit reached." });
    res.status(result.duplicate ? 200 : 201).json({ id: result.id });
  } catch (err) {
    logger.error("Report failed", err);
    res.status(500).json({ error: "Could not submit the report." });
  }
});

module.exports = { router, unmatch };
