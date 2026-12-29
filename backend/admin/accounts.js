// Suspending, banning and reinstating the member named in a report. Always through a report, so the
// record says why, and demo accounts can never be reached.

const db = require("../db");
const { changeStatus } = require("../accountStatus");
const { effectiveStatus } = require("../eligibility");
const { disconnectUser } = require("../realtime");
const { record } = require("./audit");
const { find } = require("./reports");
const { verifyStepUpTotp } = require("./session");
const { enqueueNotification } = require("../notifications/service");
const { terminateActiveCallsForUser } = require("../calls/service");

const SUSPENSION_DAYS = [1, 7, 30, null]; // null: until an admin lifts it
const DAY_MS = 24 * 60 * 60 * 1000;

// The states each action may start from. A suspension cannot replace a suspension or a ban: that would let
// a moderator shorten or lift what somebody else decided.
const ACTIONS = {
  suspend: { from: ["active"], to: "suspended", event: "member_suspended", stepUp: false },
  ban: { from: ["active", "suspended"], to: "banned", event: "member_banned", stepUp: true },
  reinstate: { from: ["suspended", "banned"], to: "active", event: "member_reinstated", stepUp: true },
};

/** Returns "ok", "missing", "conflict", or "step_up_required". */
async function act(io, reportId, staff, action, { note, days = null, code = null }) {
  const report = await find(reportId);
  if (!report) return "missing";
  const { from, to, event, stepUp } = ACTIONS[action];
  const target = report.reported_id;
  const outcome = await db.withTransaction(async (q) => {
    if (stepUp) {
      const verified = await verifyStepUpTotp(q, staff.id, code);
      if (!verified) return "step_up_required";
    }
    const account = (await q("SELECT status, suspended_until FROM profiles WHERE id = $1 FOR UPDATE", [target])).rows[0];
    if (!account || !from.includes(effectiveStatus(account))) return "conflict";
    await changeStatus(q, target, to, days && new Date(Date.now() + days * DAY_MS));
    const length = days ? `${days} ${days === 1 ? "day" : "days"}: ` : "until lifted: ";
    await record(q, { staffId: staff.id, action: event, targetId: target, reportId: report.id, note: action === "suspend" ? length + note : note });
    await enqueueNotification(q, {
      userId: target,
      type: "moderation_update",
      entityId: String(report.id),
      deepLink: "/profile/privacy-account",
      dedupeKey: `mod:${event}:${report.id}:${Date.now()}`,
      customCode: event,
    });
    return "ok";
  });
  if (outcome === "step_up_required") {
    await record(db.query, { staffId: staff.id, action: "step_up_failed", targetId: target, reportId: report.id, note: action });
    return "step_up_required";
  }
  if (outcome !== "ok") return outcome;
  // Only after the commit: a connection closed earlier could come straight back with a session that still worked.
  if (to !== "active") {
    await terminateActiveCallsForUser(io, target, "account_suspended").catch(() => {});
    disconnectUser(io, target);
  }
  return "ok";
}

module.exports = { SUSPENSION_DAYS, act };
