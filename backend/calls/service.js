// UPG-09: Server-authorized WebRTC Call Service.
// Handles transactional call creation, state transitions, concurrency locks,
// calling preferences, UPG-08 notification triggers, ring timeouts, and safety termination.

const db = require("../db");
const logger = require("../logger");
const eligibility = require("../eligibility");
const { findMatch, lockPair, notBlocked } = require("../memberSafety");
const { emitToUsers, userRoom } = require("../realtime");
const { enqueueNotification } = require("../notifications/service");
const { normalizePrivacySettings } = require("../accountLifecycle");
const { buildIceConfig } = require("./iceConfig");
const {
  ACTIVE_CALL_STATES,
  isValidCallType,
  validateTransition,
  computeVerifiedDurationSeconds,
} = require("./stateMachine");

const DEFAULT_RING_TIMEOUT_MS = 45_000;
const STALE_CONNECTING_MS = 90_000;

// In-process ring timeout handles (supplemented by durable worker sweep in backend/worker.js)
const ringTimers = new Map();

function getRingTimeoutMs() {
  const raw = parseInt(process.env.CALL_RING_TIMEOUT_MS, 10);
  return Number.isFinite(raw) && raw >= 200 ? raw : DEFAULT_RING_TIMEOUT_MS;
}

function clearRingTimer(callId) {
  const t = ringTimers.get(callId);
  if (t) {
    clearTimeout(t);
    ringTimers.delete(callId);
  }
}

function scheduleRingTimeout(io, callId) {
  clearRingTimer(callId);
  const timer = setTimeout(() => {
    ringTimers.delete(callId);
    void expireSingleRingingCall(io, callId).catch((err) => {
      logger.warn("ring timeout expiry failed", { callId, err: err?.message });
    });
  }, getRingTimeoutMs());
  timer.unref?.();
  ringTimers.set(callId, timer);
}

function serializeCall(row) {
  if (!row) return null;
  return {
    id: row.id,
    match_id: row.match_id,
    caller_id: row.caller_id,
    callee_id: row.callee_id,
    call_type: row.call_type,
    state: row.state,
    end_reason: row.end_reason ?? null,
    created_at: row.created_at,
    ringing_at: row.ringing_at ?? null,
    accepted_at: row.accepted_at ?? null,
    connected_at: row.connected_at ?? null,
    ended_at: row.ended_at ?? null,
    duration_seconds: row.duration_seconds ?? null,
    caller_name: row.caller_name ?? undefined,
    callee_name: row.callee_name ?? undefined,
  };
}

function actorRoleFor(call, userId) {
  if (!call || !userId) return null;
  if (call.caller_id === userId) return "caller";
  if (call.callee_id === userId) return "callee";
  return null;
}

/**
 * Initiates a new audio or video call inside an atomic transaction.
 * Enforces eligibility, active match, non-blocked, non-demo, calling preferences,
 * relay-only safety, and concurrent call exclusivity.
 */
async function initiateCall(io, { callerId, matchId, callType, callerIsDemo = false }) {
  if (!isValidCallType(callType)) {
    return { status: 400, error: "call_type must be 'audio' or 'video'", code: "invalid_call_type" };
  }
  if (!matchId || typeof matchId !== "string" || matchId.length > 255) {
    return { status: 400, error: "Valid match_id is required", code: "invalid_match_id" };
  }
  if (callerIsDemo) {
    return { status: 403, error: "Live calling is unavailable in demo mode.", code: "demo_forbidden" };
  }

  const outcome = await db.withTransaction(async (q) => {
    const match = await findMatch(q, matchId, callerId);
    if (!match) {
      return { status: 404, error: "Active match not found.", code: "match_not_found" };
    }
    const calleeId = match.user_a === callerId ? match.user_b : match.user_a;

    // Serialize concurrent invitations between the pair
    await lockPair(q, callerId, calleeId);

    // Double-check non-blocked inside lock
    const notBlk = await q(`SELECT 1 WHERE ${notBlocked("$1", "$2")}`, [callerId, calleeId]);
    if (!notBlk.rowCount) {
      return { status: 403, error: "Cannot call this member.", code: "blocked" };
    }

    // Load both profiles & check eligibility, demo isolation, and calling preferences
    const profiles = (
      await q(
        `SELECT id, name, status, suspended_until, birthdate, email_verified_at,
                profile_completed_at, is_demo, privacy_settings
         FROM profiles
         WHERE id IN ($1, $2)`,
        [callerId, calleeId]
      )
    ).rows;
    const caller = profiles.find((p) => p.id === callerId);
    const callee = profiles.find((p) => p.id === calleeId);
    if (!caller || !callee || caller.is_demo || callee.is_demo) {
      return { status: 403, error: "Calling is unavailable for this conversation.", code: "not_callable" };
    }
    if (!eligibility.evaluate(caller).eligible || !eligibility.evaluate(callee).eligible) {
      return { status: 403, error: "Both members must have active eligible accounts to place calls.", code: "not_eligible" };
    }

    const callerPrefs = normalizePrivacySettings(caller.privacy_settings);
    const calleePrefs = normalizePrivacySettings(callee.privacy_settings);
    if (!callerPrefs.allow_calls) {
      return { status: 403, error: "Enable calling in your privacy settings to place calls.", code: "caller_calls_disabled" };
    }
    if (!calleePrefs.allow_calls) {
      return { status: 403, error: "This member has disabled audio and video calls.", code: "callee_calls_disabled" };
    }

    // Never silently bypass a member's relay-only IP privacy setting when TURN is unavailable
    if (callerPrefs.call_relay_only) {
      const cfg = buildIceConfig(callerId, { relayOnly: true });
      if (cfg.relayOnlyUnavailable) {
        return {
          status: 409,
          error: "Relay-only call privacy is enabled, but TURN relay infrastructure is not configured on this server.",
          code: "relay_required_no_turn",
        };
      }
    }

    // Check if either participant is already in another active call
    const busy = await q(
      `SELECT id, match_id, state
       FROM calls
       WHERE state = ANY($1::text[])
         AND (caller_id IN ($2, $3) OR callee_id IN ($2, $3))
       LIMIT 1`,
      [ACTIVE_CALL_STATES, callerId, calleeId]
    );
    if (busy.rowCount > 0) {
      return {
        status: 409,
        error: "A call is already in progress for one of the participants.",
        code: "call_busy",
        active_call_id: busy.rows[0].id,
      };
    }

    // Insert as CREATED and immediately transition to RINGING within the transaction
    const inserted = (
      await q(
        `INSERT INTO calls (match_id, caller_id, callee_id, call_type, state, ringing_at, is_demo)
         VALUES ($1, $2, $3, $4, 'RINGING', NOW(), FALSE)
         RETURNING *`,
        [match.id, callerId, calleeId, callType]
      )
    ).rows[0];

    await enqueueNotification(q, {
      userId: calleeId,
      type: "incoming_call",
      actorId: callerId,
      actorName: caller.name,
      entityId: inserted.id,
      deepLink: `/chat-thread?matchId=${encodeURIComponent(match.id)}`,
      dedupeKey: `call:incoming:${inserted.id}`,
      metadata: { call_id: inserted.id, match_id: match.id, call_type: callType },
    });

    return {
      status: 201,
      call: { ...inserted, caller_name: caller.name, callee_name: callee.name },
      callerName: caller.name,
      calleeName: callee.name,
    };
  });

  if (outcome.status !== 201) return outcome;

  const call = serializeCall(outcome.call);
  scheduleRingTimeout(io, call.id);

  emitToUsers(io, [call.callee_id], "call:invite", {
    call,
    caller_name: outcome.callerName,
  });
  emitToUsers(io, [call.caller_id], "call:ringing", { call });

  return { status: 201, call };
}

/**
 * Transitions a call atomically with row lock (`FOR UPDATE`), validating both
 * state machine transitions and caller/callee/system role rules.
 */
async function transitionCall(
  io,
  { callId, actorId = null, actorRole = null, toState, endReason = null, socketId = null }
) {
  if (!callId || typeof callId !== "string") {
    return { status: 400, error: "Invalid call id", code: "invalid_call_id" };
  }

  const outcome = await db.withTransaction(async (q) => {
    const existing = (await q("SELECT * FROM calls WHERE id = $1 FOR UPDATE", [callId])).rows[0];
    if (!existing) {
      return { status: 404, error: "Call not found.", code: "call_not_found" };
    }

    const resolvedRole = actorRole || actorRoleFor(existing, actorId);
    if (!resolvedRole) {
      return { status: 403, error: "Not authorized for this call.", code: "forbidden" };
    }

    // Re-check relay-only privacy for callee on ACCEPT
    if (toState === "ACCEPTED" && resolvedRole === "callee") {
      const calleeRow = (await q("SELECT privacy_settings FROM profiles WHERE id = $1", [existing.callee_id])).rows[0];
      const calleePrefs = normalizePrivacySettings(calleeRow?.privacy_settings);
      if (calleePrefs.call_relay_only && buildIceConfig(existing.callee_id, { relayOnly: true }).relayOnlyUnavailable) {
        return {
          status: 409,
          error: "Relay-only call privacy is enabled, but TURN relay infrastructure is not configured.",
          code: "relay_required_no_turn",
        };
      }
    }

    const check = validateTransition(existing.state, toState, resolvedRole);
    if (!check.ok) {
      return { status: 409, error: check.reason, code: check.code, current_state: existing.state };
    }

    const now = new Date();
    const isTerminal = ["DECLINED", "CANCELLED", "MISSED", "FAILED", "ENDED"].includes(toState);
    const duration = isTerminal ? computeVerifiedDurationSeconds(existing.connected_at, now) : existing.duration_seconds;

    const updated = (
      await q(
        `UPDATE calls
         SET state = $2,
             end_reason = COALESCE($3, end_reason),
             accepted_device_socket_id = CASE WHEN $2 = 'ACCEPTED' THEN COALESCE($4, accepted_device_socket_id) ELSE accepted_device_socket_id END,
             accepted_at = CASE WHEN $2 = 'ACCEPTED' THEN COALESCE(accepted_at, $5) ELSE accepted_at END,
             connected_at = CASE WHEN $2 = 'CONNECTED' THEN COALESCE(connected_at, $5) ELSE connected_at END,
             ended_at = CASE WHEN $6::boolean THEN COALESCE(ended_at, $5) ELSE ended_at END,
             duration_seconds = CASE WHEN $6::boolean THEN $7 ELSE duration_seconds END,
             updated_at = $5
         WHERE id = $1
         RETURNING *`,
        [callId, toState, endReason, socketId, now, isTerminal, duration]
      )
    ).rows[0];

    if (toState === "MISSED") {
      const callerRow = (await q("SELECT name FROM profiles WHERE id = $1", [existing.caller_id])).rows[0];
      await enqueueNotification(q, {
        userId: existing.callee_id,
        type: "missed_call",
        actorId: existing.caller_id,
        actorName: callerRow?.name || null,
        entityId: existing.id,
        deepLink: `/chat-thread?matchId=${encodeURIComponent(existing.match_id)}`,
        dedupeKey: `call:missed:${existing.id}`,
        metadata: { call_id: existing.id, match_id: existing.match_id, call_type: existing.call_type },
      });
    }

    return { status: 200, call: updated, isTerminal, prevState: existing.state };
  });

  if (outcome.status !== 200) return outcome;

  const call = serializeCall(outcome.call);
  if (outcome.isTerminal || toState === "ACCEPTED") {
    clearRingTimer(call.id);
  }

  // Broadcast state transitions to authorized user rooms
  if (io) {
    if (toState === "ACCEPTED") {
      emitToUsers(io, [call.caller_id], "call:accepted", { call });
      // Multi-device callee sync: dismiss ringing on any other connected sockets of the callee
      if (socketId) {
        io.to(userRoom(call.callee_id)).except(socketId).emit("call:answered_elsewhere", { call_id: call.id, match_id: call.match_id });
      }
    } else if (toState === "DECLINED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:declined", { call });
    } else if (toState === "CANCELLED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:cancelled", { call, reason: endReason || "cancelled" });
    } else if (toState === "MISSED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:missed", { call });
    } else if (toState === "FAILED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:ended", { call, reason: endReason || "failed" });
    } else if (toState === "ENDED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:ended", { call, reason: endReason || "hangup" });
    } else if (toState === "CONNECTING" || toState === "CONNECTED") {
      emitToUsers(io, [call.caller_id, call.callee_id], "call:state", { call });
    }
  }

  return { status: 200, call };
}

async function expireSingleRingingCall(io, callId) {
  const res = await transitionCall(io, {
    callId,
    actorRole: "system",
    toState: "MISSED",
    endReason: "timeout",
  });
  return res.status === 200;
}

/**
 * Durable sweep invoked by `backend/worker.js` to expire unanswered ringing calls
 * and stalled connecting calls even if the HTTP process restarted.
 */
async function cleanupStaleCalls(io = null) {
  const ringSec = Math.max(1, Math.ceil(getRingTimeoutMs() / 1000));
  const staleRinging = (
    await db.query(
      `SELECT id FROM calls
       WHERE state IN ('CREATED', 'RINGING')
         AND created_at < NOW() - ($1 || ' seconds')::interval
       LIMIT 100`,
      [String(ringSec)]
    )
  ).rows;

  let missed = 0;
  for (const row of staleRinging) {
    if (await expireSingleRingingCall(io, row.id)) missed += 1;
  }

  const connectSec = Math.ceil(STALE_CONNECTING_MS / 1000);
  const staleConnecting = (
    await db.query(
      `SELECT id FROM calls
       WHERE state IN ('ACCEPTED', 'CONNECTING')
         AND updated_at < NOW() - ($1 || ' seconds')::interval
       LIMIT 100`,
      [String(connectSec)]
    )
  ).rows;

  let failed = 0;
  for (const row of staleConnecting) {
    const r = await transitionCall(io, {
      callId: row.id,
      actorRole: "system",
      toState: "FAILED",
      endReason: "connection_timeout",
    });
    if (r.status === 200) failed += 1;
  }

  return { missed, failed, processed: missed + failed };
}

/**
 * Immediately terminates any active calls involving a user pair (on block or unmatch).
 */
async function terminateActiveCallsForPair(io, userA, userB, reason = "blocked") {
  if (!userA || !userB) return 0;
  const rows = (
    await db.query(
      `SELECT id, state FROM calls
       WHERE state = ANY($1::text[])
         AND ((caller_id = $2 AND callee_id = $3) OR (caller_id = $3 AND callee_id = $2))`,
      [ACTIVE_CALL_STATES, userA, userB]
    )
  ).rows;

  let count = 0;
  for (const row of rows) {
    const toState = row.state === "CREATED" || row.state === "RINGING" ? "CANCELLED" : "ENDED";
    const res = await transitionCall(io, {
      callId: row.id,
      actorRole: "system",
      toState,
      endReason: reason,
    });
    if (res.status === 200) count += 1;
  }
  return count;
}

/**
 * Immediately terminates any active calls involving a single user (on suspension, ban,
 * deactivation, deletion, password change/reset, or logout-all).
 */
async function terminateActiveCallsForUser(io, userId, reason = "session_revoked") {
  if (!userId) return 0;
  const rows = (
    await db.query(
      `SELECT id, state FROM calls
       WHERE state = ANY($1::text[])
         AND (caller_id = $2 OR callee_id = $2)`,
      [ACTIVE_CALL_STATES, userId]
    )
  ).rows;

  let count = 0;
  for (const row of rows) {
    const toState = row.state === "CREATED" || row.state === "RINGING" ? "CANCELLED" : "ENDED";
    const res = await transitionCall(io, {
      callId: row.id,
      actorRole: "system",
      toState,
      endReason: reason,
    });
    if (res.status === 200) count += 1;
  }
  return count;
}

async function getActiveCallForUser(userId) {
  const row = (
    await db.query(
      `SELECT c.*, p1.name AS caller_name, p2.name AS callee_name
       FROM calls c
       JOIN profiles p1 ON p1.id = c.caller_id
       JOIN profiles p2 ON p2.id = c.callee_id
       WHERE c.state = ANY($1::text[])
         AND (c.caller_id = $2 OR c.callee_id = $2)
       ORDER BY c.created_at DESC
       LIMIT 1`,
      [ACTIVE_CALL_STATES, userId]
    )
  ).rows[0];
  return serializeCall(row);
}

async function getCallHistory(userId, { matchId = null, limit = 25 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const params = [userId, safeLimit];
  let filter = "";
  if (matchId) {
    params.push(matchId);
    filter = ` AND c.match_id = $${params.length}`;
  }
  const rows = (
    await db.query(
      `SELECT c.id, c.match_id, c.caller_id, c.callee_id, c.call_type, c.state,
              c.end_reason, c.created_at, c.ringing_at, c.accepted_at, c.connected_at,
              c.ended_at, c.duration_seconds,
              p1.name AS caller_name, p2.name AS callee_name
       FROM calls c
       JOIN profiles p1 ON p1.id = c.caller_id
       JOIN profiles p2 ON p2.id = c.callee_id
       WHERE (c.caller_id = $1 OR c.callee_id = $1)${filter}
       ORDER BY c.created_at DESC
       LIMIT $2`,
      params
    )
  ).rows;
  return rows.map(serializeCall);
}

async function authorizeActiveCallForSignal(callId, userId) {
  if (!callId || typeof callId !== "string") return null;
  const row = (
    await db.query(
      `SELECT c.*
       FROM calls c
       JOIN matches m ON m.id = c.match_id AND m.ended_at IS NULL
       WHERE c.id = $1
         AND c.state = ANY($2::text[])
         AND (c.caller_id = $3 OR c.callee_id = $3)
         AND ${notBlocked("c.caller_id", "c.callee_id")}`,
      [callId, ACTIVE_CALL_STATES, userId]
    )
  ).rows[0];
  return row || null;
}

module.exports = {
  initiateCall,
  transitionCall,
  cleanupStaleCalls,
  terminateActiveCallsForPair,
  terminateActiveCallsForUser,
  getActiveCallForUser,
  getCallHistory,
  authorizeActiveCallForSignal,
  serializeCall,
  clearRingTimer,
};
