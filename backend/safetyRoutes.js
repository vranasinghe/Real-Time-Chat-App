const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { randomUUID } = require("node:crypto");
const db = require("./db");
const { authenticateToken } = require("./auth");
const eligibility = require("./eligibility");
const logger = require("./logger");
const { visibleTo } = require("./demoAudience");
const { lockSharedPhoto } = require("./privatePhotos");
const { findMatch, lockPair, notifyRemoval, pairMatches } = require("./memberSafety");
const { messageContextFor, noteContext, openWithMessageKey } = require("./messageEnvelope");
const { recordServerOutcome } = require("./recommendationEvents");
const { maybeRecordRepeatedReports } = require("./safety/riskEngine");
const { computeReportSeverity } = require("./safety/triage");
const { analyzeTextForScam } = require("./safety/scamDetector");
const { terminateActiveCallsForPair } = require("./calls/service");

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
      if (block.rowCount) {
        await recordServerOutcome(q, {
          actorId: actor,
          candidateId: target,
          eventType: "block",
          isDemo: Boolean(req.account?.is_demo),
        });
      }
      return { match: match.rows[0], changed: !!block.rowCount };
    });
    if (!result) return unavailable(res);
    if (result.changed) {
      await terminateActiveCallsForPair(req.app.get("socketio"), actor, target, "blocked").catch(() => {});
      notifyRemoval(req.app.get("socketio"), result.match, actor, target);
    }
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
  const context = message.client_id ? messageContextFor(message) : noteContext(message.sender_id, reporterId);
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
      if (changed.rowCount) {
        const otherId = match.user_a === actor ? match.user_b : match.user_a;
        await recordServerOutcome(q, {
          actorId: actor,
          candidateId: otherId,
          eventType: "unmatch",
          isDemo: Boolean(req.account?.is_demo),
          eventKey: `unmatch:${match.id}:${actor}`,
        });
      }
      return { match, changed: !!changed.rowCount };
    });
    if (!result) return unavailable(res);
    const { match, changed } = result;
    if (changed) {
      await terminateActiveCallsForPair(req.app.get("socketio"), match.user_a, match.user_b, "unmatched").catch(() => {});
      notifyRemoval(req.app.get("socketio"), match, match.user_a, match.user_b);
    }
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
      const message = messageId == null ? null : (await q(`SELECT id, match_id, sender_id, client_id, body, CASE WHEN is_voice THEN 'voice' ELSE kind END AS kind, encrypted, created_at FROM messages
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
      const openedEvidence = message && messageEvidence(message, messageKey, actor);
      const openedText = openedEvidence && (!openedEvidence.encrypted || openedEvidence.opened) && openedEvidence.kind === "text" ? openedEvidence.body : null;
      const scamCheck = openedText ? analyzeTextForScam(openedText) : analyzeTextForScam(profile?.bio || "");
      const distinctPrev = (
        await q("SELECT COUNT(DISTINCT reporter_id)::int AS n FROM user_reports WHERE reported_id = $1 AND is_demo = false AND created_at > now() - interval '30 days'", [target])
      ).rows[0]?.n ?? 0;
      const severity = computeReportSeverity({
        reason,
        scamSeverity: scamCheck.severity,
        distinctReporters: distinctPrev + 1,
      });

      await q(`INSERT INTO user_reports (reporter_id, reported_id, match_id, message_id, reason, details, private_photo_id, id, evidence, is_demo, demo_room_id, severity, case_status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'open')`, [...params, id, { profile, message: openedEvidence }, !!req.account.is_demo, req.account.demo_room_id ?? null, severity]);

      await maybeRecordRepeatedReports(q, target, { isDemo: !!req.account.is_demo });
      return { id, severity };
    });
    if (!result) return unavailable(res);
    if (result.limited) return res.status(429).json({ error: "Daily report limit reached." });
    res.status(result.duplicate ? 200 : 201).json({ id: result.id });
  } catch (err) {
    logger.error("Report failed", err);
    res.status(500).json({ error: "Could not submit the report." });
  }
});

// ---- Block management (list & unblock) -----------------------------------------------------------
router.get("/blocks", authenticateToken, eligibility.requireEligible, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT ub.blocked_id AS user_id, p.name, ub.created_at
       FROM user_blocks ub
       LEFT JOIN profiles p ON p.id = ub.blocked_id
       WHERE ub.blocker_id = $1
       ORDER BY ub.created_at DESC
       LIMIT 200`,
      [req.user.id]
    );
    res.set("Cache-Control", "no-store").json({ blocks: rows });
  } catch (err) {
    logger.error("List blocks failed", err);
    res.status(500).json({ error: "Could not load blocked members." });
  }
});

router.delete("/blocks/:userId", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (req.account.is_demo) return readOnlyDemo(res);
  const target = req.params.userId;
  if (!validId(target) || target === req.user.id) {
    return res.status(400).json({ error: "Invalid member id." });
  }
  try {
    const removed = await db.query(
      "DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2 RETURNING blocked_id",
      [req.user.id, target]
    );
    if (!removed.rowCount) return res.status(404).json({ error: "Member is not blocked." });
    res.status(200).json({ unblocked: true, user_id: target });
  } catch (err) {
    logger.error("Unblock failed", err);
    res.status(500).json({ error: "Could not unblock member." });
  }
});

// ---- Hide / Mute management ----------------------------------------------------------------------
router.get("/mutes", authenticateToken, eligibility.requireEligible, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT um.muted_id AS user_id, p.name, um.kind, um.created_at
       FROM user_mutes um
       LEFT JOIN profiles p ON p.id = um.muted_id
       WHERE um.muter_id = $1
       ORDER BY um.created_at DESC
       LIMIT 200`,
      [req.user.id]
    );
    res.set("Cache-Control", "no-store").json({ mutes: rows });
  } catch (err) {
    logger.error("List mutes failed", err);
    res.status(500).json({ error: "Could not load muted members." });
  }
});

router.post("/mutes", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (req.account.is_demo) return readOnlyDemo(res);
  const target = req.body?.userId;
  const kind = req.body?.kind === "hide" ? "hide" : "mute";
  if (!validId(target) || target === req.user.id) {
    return res.status(400).json({ error: "Choose another member to mute or hide." });
  }
  try {
    const visible = await db.query("SELECT 1 FROM profiles WHERE id = $1 AND is_demo = false", [target]);
    if (!visible.rowCount) return unavailable(res);
    await db.query(
      `INSERT INTO user_mutes (muter_id, muted_id, kind)
       VALUES ($1, $2, $3)
       ON CONFLICT (muter_id, muted_id) DO UPDATE SET kind = EXCLUDED.kind`,
      [req.user.id, target, kind]
    );
    res.status(201).json({ user_id: target, kind });
  } catch (err) {
    logger.error("Mute failed", err);
    res.status(500).json({ error: "Could not update mute setting." });
  }
});

router.delete("/mutes/:userId", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (req.account.is_demo) return readOnlyDemo(res);
  const target = req.params.userId;
  if (!validId(target) || target === req.user.id) {
    return res.status(400).json({ error: "Invalid member id." });
  }
  try {
    const removed = await db.query(
      "DELETE FROM user_mutes WHERE muter_id = $1 AND muted_id = $2 RETURNING muted_id",
      [req.user.id, target]
    );
    if (!removed.rowCount) return res.status(404).json({ error: "Member is not muted." });
    res.status(200).json({ unmuted: true, user_id: target });
  } catch (err) {
    logger.error("Unmute failed", err);
    res.status(500).json({ error: "Could not unmute member." });
  }
});

// ---- Member Appeals (session-authenticated so suspended/banned or restricted members can appeal) ---
router.get("/appeals", authenticateToken, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, target_type, target_id, reason, status, review_note, created_at, reviewed_at
       FROM safety_appeals
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 20`,
      [req.user.id]
    );
    res.set("Cache-Control", "no-store").json({ appeals: rows });
  } catch (err) {
    logger.error("List appeals failed", err);
    res.status(500).json({ error: "Could not load appeals." });
  }
});

router.post("/appeals", authenticateToken, async (req, res) => {
  if (req.account?.is_demo) return readOnlyDemo(res);
  const targetType = req.body?.target_type;
  const targetId = typeof req.body?.target_id === "string" ? req.body.target_id.trim().slice(0, 255) : null;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

  if (!["account_status", "moderation_item"].includes(targetType)) {
    return res.status(400).json({ error: "Choose account_status or moderation_item for your appeal." });
  }
  if (reason.length < 10 || reason.length > 1000) {
    return res.status(400).json({ error: "Explain your appeal in 10 to 1,000 characters." });
  }

  try {
    const openCount = (
      await db.query(
        "SELECT COUNT(*)::int AS n FROM safety_appeals WHERE user_id = $1 AND status = 'open'",
        [req.user.id]
      )
    ).rows[0]?.n ?? 0;
    if (openCount >= 3) {
      return res.status(429).json({ code: "appeal_limit_reached", error: "You already have open appeals awaiting human review." });
    }

    const id = randomUUID();
    const { rows } = await db.query(
      `INSERT INTO safety_appeals (id, user_id, target_type, target_id, reason, status, is_demo)
       VALUES ($1, $2, $3, $4, $5, 'open', false)
       RETURNING id, target_type, target_id, reason, status, created_at`,
      [id, req.user.id, targetType, targetId, reason]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    logger.error("Submit appeal failed", err);
    res.status(500).json({ error: "Could not submit your appeal." });
  }
});

const appealLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: parseInt(process.env.APPEAL_RATE_LIMIT, 10) || 10,
  message: { error: "Too many appeal attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

// Allows a suspended or banned member (whose sessions were revoked) to submit an appeal
// by verifying their email + password without re-opening a session.
router.post("/appeals/restricted", appealLimiter, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required to verify your identity." });
  }
  if (reason.length < 10 || reason.length > 1000) {
    return res.status(400).json({ error: "Explain your appeal in 10 to 1,000 characters." });
  }

  try {
    const row = (
      await db.query("SELECT id, password, status, suspended_until, is_demo FROM profiles WHERE lower(email) = $1", [email])
    ).rows[0];
    if (!row || row.is_demo || !(await bcrypt.compare(password, row.password))) {
      return res.status(401).json({ error: "Invalid email or password." });
    }
    const status = eligibility.effectiveStatus(row);
    if (!["suspended", "banned"].includes(status)) {
      return res.status(400).json({ error: "Your account is active; sign in to submit moderation appeals." });
    }
    const openCount = (
      await db.query("SELECT COUNT(*)::int AS n FROM safety_appeals WHERE user_id = $1 AND status = 'open'", [row.id])
    ).rows[0]?.n ?? 0;
    if (openCount >= 3) {
      return res.status(429).json({ code: "appeal_limit_reached", error: "You already have open appeals awaiting human review." });
    }

    const id = randomUUID();
    const { rows } = await db.query(
      `INSERT INTO safety_appeals (id, user_id, target_type, target_id, reason, status, is_demo)
       VALUES ($1, $2, 'account_status', $2, $3, 'open', false)
       RETURNING id, target_type, target_id, reason, status, created_at`,
      [id, row.id, reason]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    logger.error("Restricted account appeal failed", err);
    res.status(500).json({ error: "Could not submit your appeal." });
  }
});

module.exports = { router, unmatch };
