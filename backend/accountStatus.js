// The ONE place an account's status changes (used by the staff dashboard, see admin/accounts.js, and by tests).
//
//   suspended | banned | deleted | pending_deletion  -> every session ends (token_version is bumped), every live
//                                                       socket is closed, and the member can neither sign in
//                                                       (suspended / banned / deleted) nor be reached.
//   active                                            -> lifts the restriction (existing sessions stay ended;
//                                                       the member signs in again).
// Nothing is deleted here; content removal and account deletion are separate, reviewed processes.

const db = require("./db");
const { disconnectUser } = require("./realtime");

const STATUSES = ["active", "suspended", "banned", "pending_deletion", "deleted"];

/**
 * Changes the status with the caller's query function, so it can share a transaction. The caller must call
 * disconnectUser after the commit; setAccountStatus does both.
 */
async function changeStatus(query, userId, status, { suspendedUntil = null, reason = null } = {}) {
  if (!STATUSES.includes(status)) throw new Error("unknown account status: " + status);
  const result = await query(
    `UPDATE profiles
     SET status = $2, suspended_until = $3, status_reason = $4, status_changed_at = NOW(), token_version = token_version + 1
     WHERE id = $1 RETURNING id, status, suspended_until`,
    [userId, status, status === "suspended" ? suspendedUntil : null, reason]
  );
  if (!result.rows[0]) throw new Error("no such account");
  return result.rows[0];
}

/**
 * @param {import("socket.io").Server | null} io  used to close live sockets (may be null in scripts)
 * @param {string} userId
 * @param {string} status one of STATUSES
 * @param {{ suspendedUntil?: Date | string | null, reason?: string | null }} [options]  reason: what the member is
 *   told, a key of eligibility.STATUS_REASONS
 */
async function setAccountStatus(io, userId, status, options) {
  const changed = await changeStatus(db.query, userId, status, options);
  if (status !== "active") disconnectUser(io, userId);
  return changed;
}

module.exports = { changeStatus, setAccountStatus, STATUSES };
