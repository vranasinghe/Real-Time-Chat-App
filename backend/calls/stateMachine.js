// UPG-09: Server-authorized WebRTC Call State Machine.
// Pure, database-free rules governing valid states, transitions, actor roles, and verified duration.

const CALL_STATES = Object.freeze([
  "CREATED",
  "RINGING",
  "ACCEPTED",
  "CONNECTING",
  "CONNECTED",
  "DECLINED",
  "CANCELLED",
  "MISSED",
  "FAILED",
  "ENDED",
]);

const ACTIVE_CALL_STATES = Object.freeze([
  "CREATED",
  "RINGING",
  "ACCEPTED",
  "CONNECTING",
  "CONNECTED",
]);

const TERMINAL_CALL_STATES = Object.freeze([
  "DECLINED",
  "CANCELLED",
  "MISSED",
  "FAILED",
  "ENDED",
]);

const CALL_TYPES = Object.freeze(["audio", "video"]);

const ALLOWED_TRANSITIONS = Object.freeze({
  CREATED: Object.freeze(["RINGING", "CANCELLED", "FAILED", "MISSED"]),
  RINGING: Object.freeze(["ACCEPTED", "DECLINED", "CANCELLED", "MISSED", "FAILED"]),
  ACCEPTED: Object.freeze(["CONNECTING", "CONNECTED", "ENDED", "FAILED", "CANCELLED"]),
  CONNECTING: Object.freeze(["CONNECTED", "ENDED", "FAILED"]),
  CONNECTED: Object.freeze(["ENDED", "FAILED"]),
  DECLINED: Object.freeze([]),
  CANCELLED: Object.freeze([]),
  MISSED: Object.freeze([]),
  FAILED: Object.freeze([]),
  ENDED: Object.freeze([]),
});

const ACTIVE_SET = new Set(ACTIVE_CALL_STATES);
const TERMINAL_SET = new Set(TERMINAL_CALL_STATES);

function isActiveState(state) {
  return ACTIVE_SET.has(state);
}

function isTerminalState(state) {
  return TERMINAL_SET.has(state);
}

function isValidCallType(type) {
  return type === "audio" || type === "video";
}

function canTransition(fromState, toState) {
  const allowed = ALLOWED_TRANSITIONS[fromState];
  return Array.isArray(allowed) && allowed.includes(toState);
}

/**
 * Validates both state transition legality AND actor role authorization.
 * `actorRole` is one of: 'caller' | 'callee' | 'system'.
 */
function validateTransition(fromState, toState, actorRole) {
  if (!canTransition(fromState, toState)) {
    return { ok: false, code: "invalid_transition", reason: `Cannot transition call from ${fromState} to ${toState}` };
  }
  if (actorRole === "system") return { ok: true };

  if (actorRole !== "caller" && actorRole !== "callee") {
    return { ok: false, code: "forbidden_actor", reason: "Actor is not a participant in this call" };
  }

  switch (toState) {
    case "RINGING":
      return actorRole === "caller"
        ? { ok: true }
        : { ok: false, code: "forbidden_role", reason: "Only caller or system can mark call ringing" };
    case "ACCEPTED":
    case "DECLINED":
      return actorRole === "callee"
        ? { ok: true }
        : { ok: false, code: "forbidden_role", reason: `Only callee can transition call to ${toState}` };
    case "CANCELLED":
      return actorRole === "caller"
        ? { ok: true }
        : { ok: false, code: "forbidden_role", reason: "Only caller or system can cancel an unanswered call" };
    case "MISSED":
      return { ok: false, code: "forbidden_role", reason: "Only server timeout can mark a call missed" };
    case "CONNECTING":
    case "CONNECTED":
    case "ENDED":
    case "FAILED":
      return { ok: true };
    default:
      return { ok: false, code: "invalid_transition", reason: `Unhandled target state ${toState}` };
  }
}

/**
 * Computes verified duration in whole seconds ONLY when the call actually reached CONNECTED.
 */
function computeVerifiedDurationSeconds(connectedAt, endedAt = new Date()) {
  if (!connectedAt) return null;
  const startMs = connectedAt instanceof Date ? connectedAt.getTime() : Date.parse(connectedAt);
  const endMs = endedAt instanceof Date ? endedAt.getTime() : Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

module.exports = {
  CALL_STATES,
  ACTIVE_CALL_STATES,
  TERMINAL_CALL_STATES,
  CALL_TYPES,
  ALLOWED_TRANSITIONS,
  isActiveState,
  isTerminalState,
  isValidCallType,
  canTransition,
  validateTransition,
  computeVerifiedDurationSeconds,
};
