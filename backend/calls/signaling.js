// UPG-09: Authenticated, rate-limited Socket.IO WebRTC signaling handler.
//
// Security guarantees:
//  - Uses existing authenticated `user:<id>` socket rooms ONLY — never public signaling rooms.
//  - Re-validates live session + account eligibility on every event.
//  - Per-user sliding-window rate limiter prevents signaling flood attacks.
//  - Verifies active call membership, active match, and non-blocked state before forwarding SDP/ICE.
//  - Validates SDP and ICE candidate shapes and byte limits.

const session = require("../session");
const eligibility = require("../eligibility");
const logger = require("../logger");
const { emitToUsers } = require("../realtime");
const callService = require("./service");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SDP_BYTES = 65_536;
const MAX_ICE_CANDIDATE_BYTES = 4_096;

const SIGNAL_WINDOW_MS = 10_000;
const SIGNAL_LIMIT_PER_WINDOW = parseInt(process.env.CALL_SIGNAL_RATE_LIMIT, 10) || 120;

// In-memory sliding-window buckets keyed by userId
const rateBuckets = new Map();

function allowSignal(userId, now = Date.now()) {
  let bucket = rateBuckets.get(userId);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + SIGNAL_WINDOW_MS };
    rateBuckets.set(userId, bucket);
  }
  if (bucket.count >= SIGNAL_LIMIT_PER_WINDOW) return false;
  bucket.count += 1;
  return true;
}

function validateSdp(expectedType, sdpObj) {
  if (!sdpObj || typeof sdpObj !== "object") return "SDP payload must be an object";
  if (sdpObj.type !== expectedType) return `SDP type must be '${expectedType}'`;
  if (typeof sdpObj.sdp !== "string" || sdpObj.sdp.length < 10 || sdpObj.sdp.length > MAX_SDP_BYTES) {
    return "SDP content is invalid or exceeds maximum size";
  }
  if (!sdpObj.sdp.includes("v=0")) return "SDP content is malformed";
  return null;
}

function validateIceCandidate(candidateObj) {
  if (!candidateObj || typeof candidateObj !== "object") return "ICE candidate must be an object";
  if (typeof candidateObj.candidate !== "string" || candidateObj.candidate.length > MAX_ICE_CANDIDATE_BYTES) {
    return "ICE candidate string is invalid or too large";
  }
  if (candidateObj.sdpMid !== undefined && candidateObj.sdpMid !== null && typeof candidateObj.sdpMid !== "string") {
    return "sdpMid must be a string or null";
  }
  if (
    candidateObj.sdpMLineIndex !== undefined &&
    candidateObj.sdpMLineIndex !== null &&
    (!Number.isInteger(candidateObj.sdpMLineIndex) || candidateObj.sdpMLineIndex < 0 || candidateObj.sdpMLineIndex > 64)
  ) {
    return "sdpMLineIndex must be an integer between 0 and 64";
  }
  return null;
}

function replyAck(ack, payload) {
  if (typeof ack === "function") {
    try {
      ack(payload);
    } catch {
      // Ignore client ack failure
    }
  }
}

async function verifyLiveCaller(socket) {
  const userId = socket.data?.userId;
  if (!userId) return { error: "unauthenticated" };
  if (!allowSignal(userId)) return { error: "rate_limited" };
  const { account, problem } = await session.loadSession({ id: userId, tv: socket.data.tv });
  if (problem || !account || !eligibility.evaluate(account).eligible) {
    return { error: "not_eligible" };
  }
  return { userId, account };
}

function registerCallSignaling(io, socket) {
  // 1. Call invitation via socket (delegates to the same transactional service as POST /api/calls)
  socket.on("call:invite", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const res = await callService.initiateCall(io, {
        callerId: auth.userId,
        matchId: payload?.match_id,
        callType: payload?.call_type,
        callerIsDemo: Boolean(auth.account.is_demo),
      });
      if (res.status !== 201) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:invite socket error", err);
      return replyAck(ack, { ok: false, code: "server_error", error: "Could not start call" });
    }
  });

  // 2. Call acceptance (callee only, records accepting socket for multi-device dismissal)
  socket.on("call:accept", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const res = await callService.transitionCall(io, {
        callId,
        actorId: auth.userId,
        toState: "ACCEPTED",
        socketId: socket.id,
      });
      if (res.status !== 200) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:accept socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 3. Call rejection (callee only)
  socket.on("call:decline", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const res = await callService.transitionCall(io, {
        callId,
        actorId: auth.userId,
        toState: "DECLINED",
        endReason: "declined",
      });
      if (res.status !== 200) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:decline socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 4. Call cancel (caller only, before connected)
  socket.on("call:cancel", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const res = await callService.transitionCall(io, {
        callId,
        actorId: auth.userId,
        toState: "CANCELLED",
        endReason: "cancelled",
      });
      if (res.status !== 200) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:cancel socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 5. SDP Offer forwarding
  socket.on("call:offer", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const sdpErr = validateSdp("offer", payload?.sdp);
      if (sdpErr) return replyAck(ack, { ok: false, code: "invalid_sdp", error: sdpErr });

      const call = await callService.authorizeActiveCallForSignal(callId, auth.userId);
      if (!call || !["ACCEPTED", "CONNECTING", "CONNECTED"].includes(call.state)) {
        return replyAck(ack, { ok: false, code: "call_not_ready" });
      }
      if (call.state === "ACCEPTED") {
        await callService.transitionCall(io, { callId, actorId: auth.userId, toState: "CONNECTING" });
      }
      const peerId = call.caller_id === auth.userId ? call.callee_id : call.caller_id;
      emitToUsers(io, [peerId], "call:offer", {
        call_id: call.id,
        from_user_id: auth.userId,
        sdp: { type: "offer", sdp: payload.sdp.sdp },
      });
      return replyAck(ack, { ok: true });
    } catch (err) {
      logger.error("call:offer socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 6. SDP Answer forwarding
  socket.on("call:answer", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const sdpErr = validateSdp("answer", payload?.sdp);
      if (sdpErr) return replyAck(ack, { ok: false, code: "invalid_sdp", error: sdpErr });

      const call = await callService.authorizeActiveCallForSignal(callId, auth.userId);
      if (!call || !["ACCEPTED", "CONNECTING", "CONNECTED"].includes(call.state)) {
        return replyAck(ack, { ok: false, code: "call_not_ready" });
      }
      if (call.state === "ACCEPTED") {
        await callService.transitionCall(io, { callId, actorId: auth.userId, toState: "CONNECTING" });
      }
      const peerId = call.caller_id === auth.userId ? call.callee_id : call.caller_id;
      emitToUsers(io, [peerId], "call:answer", {
        call_id: call.id,
        from_user_id: auth.userId,
        sdp: { type: "answer", sdp: payload.sdp.sdp },
      });
      return replyAck(ack, { ok: true });
    } catch (err) {
      logger.error("call:answer socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 7. Trickle ICE candidate forwarding
  socket.on("call:ice-candidate", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      const iceErr = validateIceCandidate(payload?.candidate);
      if (iceErr) return replyAck(ack, { ok: false, code: "invalid_ice", error: iceErr });

      const call = await callService.authorizeActiveCallForSignal(callId, auth.userId);
      if (!call || !["ACCEPTED", "CONNECTING", "CONNECTED"].includes(call.state)) {
        return replyAck(ack, { ok: false, code: "call_not_ready" });
      }
      const peerId = call.caller_id === auth.userId ? call.callee_id : call.caller_id;
      emitToUsers(io, [peerId], "call:ice-candidate", {
        call_id: call.id,
        from_user_id: auth.userId,
        candidate: {
          candidate: payload.candidate.candidate,
          sdpMid: payload.candidate.sdpMid ?? null,
          sdpMLineIndex: payload.candidate.sdpMLineIndex ?? null,
        },
      });
      return replyAck(ack, { ok: true });
    } catch (err) {
      logger.error("call:ice-candidate socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 8. Peer connection state reporting (CONNECTING / CONNECTED / FAILED)
  socket.on("call:state", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      const requested = String(payload?.state || "").toUpperCase();
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });
      if (!["CONNECTING", "CONNECTED", "FAILED"].includes(requested)) {
        return replyAck(ack, { ok: false, code: "invalid_state" });
      }
      const res = await callService.transitionCall(io, {
        callId,
        actorId: auth.userId,
        toState: requested,
        endReason: requested === "FAILED" ? (typeof payload?.reason === "string" ? payload.reason.slice(0, 64) : "ice_failed") : null,
      });
      if (res.status !== 200) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:state socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });

  // 9. Hang-up (either participant)
  socket.on("call:hangup", async (payload, ack) => {
    try {
      const auth = await verifyLiveCaller(socket);
      if (auth.error) return replyAck(ack, { ok: false, code: auth.error });
      const callId = payload?.call_id;
      if (!UUID_RE.test(String(callId || ""))) return replyAck(ack, { ok: false, code: "invalid_call_id" });

      const active = await callService.authorizeActiveCallForSignal(callId, auth.userId);
      const targetState =
        active && (active.state === "CREATED" || active.state === "RINGING") && active.caller_id === auth.userId
          ? "CANCELLED"
          : "ENDED";
      const res = await callService.transitionCall(io, {
        callId,
        actorId: auth.userId,
        toState: targetState,
        endReason: targetState === "CANCELLED" ? "cancelled" : "hangup",
      });
      if (res.status !== 200) return replyAck(ack, { ok: false, code: res.code, error: res.error });
      return replyAck(ack, { ok: true, call: res.call });
    } catch (err) {
      logger.error("call:hangup socket error", err);
      return replyAck(ack, { ok: false, code: "server_error" });
    }
  });
}

function resetSignalRateLimits() {
  rateBuckets.clear();
}

module.exports = {
  registerCallSignaling,
  allowSignal,
  validateSdp,
  validateIceCandidate,
  resetSignalRateLimits,
};
