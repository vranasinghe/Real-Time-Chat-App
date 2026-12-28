// Suspending, banning and reinstating the member named in a report. Always through a report, so the
// record says why, and demo accounts can never be reached.

const db = require("../db");
const { changeStatus } = require("../accountStatus");
const { effectiveStatus, STATUS_REASONS } = require("../eligibility");
const { disconnectUser } = require("../realtime");
const { record } = require("./audit");
const { find } = require("./reports");

const SUSPENSION_DAYS = [1, 7, 30, null]; // null: until an admin lifts it
const REASONS = Object.keys(STATUS_REASONS);
const DAY_MS = 24 * 60 * 60 * 1000;

// The states each action may start from. A suspension cannot replace a suspension or a ban: that would let
// a moderator shorten or lift what somebody else decided.
const ACTIONS = {
  suspend: { from: ["active"], to: "suspended", event: "member_suspended" },
  ban: { from: ["active", "suspended"], to: "banned", event: "member_banned" },
  reinstate: { from: ["suspended", "banned"], to: "active", event: "member_reinstated" },
};

/** Returns "ok", "missing" (no such report) or "conflict" (the account's state does not allow it). */
async function act(io, reportId, staff, action, { note, reason = null, days = null }) {
  const report = await find(reportId);
  if (!report) return "missing";
  const { from, to, event } = ACTIONS[action];
  const target = report.reported_id;
  const done = await db.withTransaction(async (q) => {
    const account = (await q("SELECT status, suspended_until FROM profiles WHERE id = $1 FOR UPDATE", [target])).rows[0];
    if (!account || !from.includes(effectiveStatus(account))) return false;
    await changeStatus(q, target, to, { suspendedUntil: days && new Date(Date.now() + days * DAY_MS), reason });
    const length = days ? `${days} ${days === 1 ? "day" : "days"}` : "until lifted";
    const decided = { suspend: `${length}, ${reason}: `, ban: `${reason}: `, reinstate: "" }[action];
    await record(q, { staffId: staff.id, action: event, targetId: target, reportId: report.id, note: decided + note });
    return true;
  });
  if (!done) return "conflict";
  // Only after the commit: a connection closed earlier could come straight back with a session that still worked.
  if (to !== "active") disconnectUser(io, target);
  return "ok";
}

module.exports = { REASONS, SUSPENSION_DAYS, act };
