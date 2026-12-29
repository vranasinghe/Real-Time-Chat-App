// Helpers for delivering realtime events to the people in a match.
//
// Every authenticated socket joins `user:<id>` on connect (see index.js), so
// events are addressed to users, not to per-match rooms. Socket.io de-duplicates
// across chained rooms, so a socket that is in several of them gets one copy.

const distributedState = require("./infra/distributedState");

const userRoom = (userId) => `user:${userId}`;

function emitToUsers(io, userIds, event, payload) {
  if (!userIds || userIds.length === 0) return;
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueIds.length === 0) return;
  if (io) {
    let target = io;
    for (const id of uniqueIds) {
      target = target.to(userRoom(id));
    }
    target.emit(event, payload);
  }
  // Forward across peer instances when Redis pub/sub backplane is connected
  distributedState.publishEmitToUsers(uniqueIds, event, payload);
}

// Every supported client belongs to its own user room.
function emitToMatch(io, match, event, payload) {
  if (!match) return;
  emitToUsers(io, [match.user_a, match.user_b], event, payload);
}

// Closes every live socket of a member (all devices across all instances). Used when an account is
// suspended, banned or deleted, so a connection opened earlier cannot keep receiving or sending anything.
function disconnectUser(io, userId) {
  if (!userId) return;
  if (io) io.in(userRoom(userId)).disconnectSockets(true);
  distributedState.publishDisconnectUser(userId);
}

module.exports = { userRoom, emitToUsers, emitToMatch, disconnectUser };
