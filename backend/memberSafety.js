const { emitToUsers } = require("./realtime");

// A block applies in both directions. An ended match also stays out of discovery
// and cannot be recreated by replaying either participant's old likes.
const pairMatches = (alias, a, b) =>
  `((${alias}.user_a = ${a} AND ${alias}.user_b = ${b}) OR (${alias}.user_a = ${b} AND ${alias}.user_b = ${a}))`;

const notBlocked = (a, b) => `NOT EXISTS (
  SELECT 1 FROM user_blocks ub WHERE
    (ub.blocker_id = ${a} AND ub.blocked_id = ${b}) OR
    (ub.blocker_id = ${b} AND ub.blocked_id = ${a})
)`;

const canConnect = (a, b) => `${notBlocked(a, b)} AND NOT EXISTS (
  SELECT 1 FROM matches ended WHERE ended.ended_at IS NOT NULL AND ${pairMatches("ended", a, b)}
)`;

const activeMatch = (alias) =>
  `${alias}.ended_at IS NULL AND ${notBlocked(`${alias}.user_a`, `${alias}.user_b`)}`;

// Serialize pair lifecycle operations, including simultaneous reciprocal swipes.
function lockPair(query, a, b) {
  return query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([a, b].sort())]);
}

function findMatch(query, matchId, userId, { active = true, lock = false } = {}) {
  return query(
    `SELECT m.* FROM matches m WHERE m.id = $1 AND (m.user_a = $2 OR m.user_b = $2)
     ${active ? `AND ${activeMatch("m")}` : ""} ${lock ? "FOR UPDATE OF m" : ""}`,
    [matchId, userId]
  ).then(result => result.rows[0] ?? null);
}

function notifyRemoval(io, match, a, b) {
  if (match) io?.in(match.id).socketsLeave(match.id);
  emitToUsers(io, [a, b], "connection_removed", { match_id: match?.id ?? null });
}

module.exports = { activeMatch, canConnect, findMatch, lockPair, notBlocked, notifyRemoval, pairMatches };
