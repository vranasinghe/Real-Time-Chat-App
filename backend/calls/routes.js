// UPG-09: REST API for WebRTC call lifecycle, ephemeral ICE/TURN credentials, and call history.
// Mounted at /api/calls. Every endpoint requires an authenticated, eligible account.

const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("../db");
const logger = require("../logger");
const { authenticateToken } = require("../auth");
const eligibility = require("../eligibility");
const { normalizePrivacySettings } = require("../accountLifecycle");
const { buildIceConfig } = require("./iceConfig");
const callService = require("./service");

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const callCreateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.CALL_CREATE_RATE_LIMIT, 10) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many call attempts. Please try again shortly.", code: "rate_limited" },
});

const iceLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: parseInt(process.env.CALL_ICE_RATE_LIMIT, 10) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many ICE configuration requests.", code: "rate_limited" },
});

// GET /api/calls/ice-config — scoped, short-lived STUN/TURN credentials
router.get("/ice-config", authenticateToken, eligibility.requireEligible, iceLimiter, async (req, res) => {
  try {
    const row = (await db.query("SELECT privacy_settings FROM profiles WHERE id = $1", [req.user.id])).rows[0];
    const prefs = normalizePrivacySettings(row?.privacy_settings);
    const config = buildIceConfig(req.user.id, { relayOnly: prefs.call_relay_only });
    res.set("Cache-Control", "no-store").json(config);
  } catch (err) {
    logger.error("GET /api/calls/ice-config failed", err);
    res.status(500).json({ error: "Could not load calling configuration." });
  }
});

// POST /api/calls — initiate a 1:1 audio or video call
router.post("/", authenticateToken, eligibility.requireEligible, callCreateLimiter, async (req, res) => {
  try {
    const result = await callService.initiateCall(req.app.get("socketio"), {
      callerId: req.user.id,
      matchId: req.body?.match_id,
      callType: req.body?.call_type,
      callerIsDemo: Boolean(req.account?.is_demo),
    });
    if (result.status !== 201) {
      return res.status(result.status).json({
        error: result.error,
        code: result.code,
        active_call_id: result.active_call_id,
      });
    }
    res.status(201).json({ call: result.call });
  } catch (err) {
    logger.error("POST /api/calls failed", err);
    res.status(500).json({ error: "Could not start call." });
  }
});

// GET /api/calls/active — current active call for the member (reconnect / multi-device hydration)
router.get("/active", authenticateToken, eligibility.requireEligible, async (req, res) => {
  try {
    const call = await callService.getActiveCallForUser(req.user.id);
    res.set("Cache-Control", "no-store").json({ call });
  } catch (err) {
    logger.error("GET /api/calls/active failed", err);
    res.status(500).json({ error: "Could not fetch active call." });
  }
});

// GET /api/calls/history — minimal call metadata history (no media stored)
router.get("/history", authenticateToken, eligibility.requireEligible, async (req, res) => {
  try {
    const matchId = typeof req.query.match_id === "string" ? req.query.match_id.trim() : null;
    const limit = parseInt(req.query.limit, 10) || 25;
    const calls = await callService.getCallHistory(req.user.id, { matchId, limit });
    res.set("Cache-Control", "no-store").json({ calls });
  } catch (err) {
    logger.error("GET /api/calls/history failed", err);
    res.status(500).json({ error: "Could not load call history." });
  }
});

// POST /api/calls/:callId/accept
router.post("/:callId/accept", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (!UUID_RE.test(req.params.callId)) return res.status(400).json({ error: "Invalid call id" });
  try {
    const result = await callService.transitionCall(req.app.get("socketio"), {
      callId: req.params.callId,
      actorId: req.user.id,
      toState: "ACCEPTED",
      socketId: typeof req.body?.socket_id === "string" ? req.body.socket_id.slice(0, 128) : null,
    });
    if (result.status !== 200) return res.status(result.status).json({ error: result.error, code: result.code });
    res.json({ call: result.call });
  } catch (err) {
    logger.error("POST /api/calls/:callId/accept failed", err);
    res.status(500).json({ error: "Could not accept call." });
  }
});

// POST /api/calls/:callId/decline
router.post("/:callId/decline", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (!UUID_RE.test(req.params.callId)) return res.status(400).json({ error: "Invalid call id" });
  try {
    const result = await callService.transitionCall(req.app.get("socketio"), {
      callId: req.params.callId,
      actorId: req.user.id,
      toState: "DECLINED",
      endReason: "declined",
    });
    if (result.status !== 200) return res.status(result.status).json({ error: result.error, code: result.code });
    res.json({ call: result.call });
  } catch (err) {
    logger.error("POST /api/calls/:callId/decline failed", err);
    res.status(500).json({ error: "Could not decline call." });
  }
});

// POST /api/calls/:callId/cancel
router.post("/:callId/cancel", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (!UUID_RE.test(req.params.callId)) return res.status(400).json({ error: "Invalid call id" });
  try {
    const result = await callService.transitionCall(req.app.get("socketio"), {
      callId: req.params.callId,
      actorId: req.user.id,
      toState: "CANCELLED",
      endReason: "cancelled",
    });
    if (result.status !== 200) return res.status(result.status).json({ error: result.error, code: result.code });
    res.json({ call: result.call });
  } catch (err) {
    logger.error("POST /api/calls/:callId/cancel failed", err);
    res.status(500).json({ error: "Could not cancel call." });
  }
});

// POST /api/calls/:callId/end
router.post("/:callId/end", authenticateToken, eligibility.requireEligible, async (req, res) => {
  if (!UUID_RE.test(req.params.callId)) return res.status(400).json({ error: "Invalid call id" });
  try {
    const active = await callService.authorizeActiveCallForSignal(req.params.callId, req.user.id);
    const toState =
      active && (active.state === "CREATED" || active.state === "RINGING") && active.caller_id === req.user.id
        ? "CANCELLED"
        : "ENDED";
    const result = await callService.transitionCall(req.app.get("socketio"), {
      callId: req.params.callId,
      actorId: req.user.id,
      toState,
      endReason: toState === "CANCELLED" ? "cancelled" : "hangup",
    });
    if (result.status !== 200) return res.status(result.status).json({ error: result.error, code: result.code });
    res.json({ call: result.call });
  } catch (err) {
    logger.error("POST /api/calls/:callId/end failed", err);
    res.status(500).json({ error: "Could not end call." });
  }
});

module.exports = { router };
