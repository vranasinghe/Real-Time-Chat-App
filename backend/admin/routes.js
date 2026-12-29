// The staff API. Mounted at /api/admin and used only by the dashboard in admin/.
// Answers 404 to everything until ADMIN_ORIGIN and ADMIN_TOTP_KEY are set.

const express = require("express");
const rateLimit = require("express-rate-limit");
const config = require("../config");
const logger = require("../logger");
const {
  DEMO_STAFF_ACCOUNTS,
  clearCookie,
  isDemoStaffEmail,
  requireAdmin,
  requireDashboard,
  requireStaff,
  revokeAllSessions,
  setCookie,
  signIn,
  signInDemo,
  signOut,
} = require("./session");
const { cleanEmail } = require("./staff");
const accounts = require("./accounts");
const reports = require("./reports");
const moderation = require("./moderation");
const aiTelemetry = require("../ai/telemetry");

const router = express.Router();

const handle = (what, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    logger.error(`admin: ${what} failed`, err);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};
const notFound = (res) => res.status(404).json({ error: "Not found" });

router.use((req, res, next) => {
  if (!config.admin.enabled) return notFound(res);
  res.set("Cache-Control", "no-store");
  next();
});
router.use(requireDashboard);

const limited = { error: "Too many attempts. Please try again in 15 minutes.", code: "rate_limited" };
const limits = { windowMs: 15 * 60 * 1000, standardHeaders: true, legacyHeaders: false, message: limited };
// Each password check is slow on purpose, so one address may only ask for so many.
const addressLimiter = rateLimit({ ...limits, limit: parseInt(process.env.ADMIN_LOGIN_IP_LIMIT, 10) || 50 });
// With the address in the key, a stranger who knows a staff e-mail cannot lock that person out.
const failureLimiter = rateLimit({
  ...limits, limit: 10, skipSuccessfulRequests: true,
  keyGenerator: (req) => `${cleanEmail(req.body?.email)}|${req.ip}`,
});

router.post("/login", addressLimiter, failureLimiter, handle("sign-in", async (req, res) => {
  const opened = await signIn(req.body);
  if (!opened) return res.status(401).json({ error: "The e-mail, password or code is not right.", code: "invalid_credentials" });
  setCookie(res, opened.token);
  res.json({ staff: { ...opened.staff, is_demo: isDemoStaffEmail(opened.staff.email) } });
}));

router.get("/demo-status", (req, res) => {
  const enabled = Boolean(config.demoLoginEnabled && config.admin.enabled);
  res.json({
    enabled,
    accounts: enabled ? Object.values(DEMO_STAFF_ACCOUNTS) : [],
  });
});

router.post("/demo-login", addressLimiter, handle("demo sign-in", async (req, res) => {
  if (!config.demoLoginEnabled) return notFound(res);
  const role = typeof req.body?.role === "string" ? req.body.role.trim().toLowerCase() : "";
  if (!["admin", "staff", "moderator"].includes(role)) {
    return res.status(400).json({ error: "Choose admin or staff demo account." });
  }
  const opened = await signInDemo(role);
  if (!opened) return notFound(res);
  setCookie(res, opened.token);
  res.json({ staff: opened.staff });
}));

router.get("/me", requireStaff, (req, res) => res.json({
  staff: { email: req.staff.email, role: req.staff.role, is_demo: isDemoStaffEmail(req.staff.email) },
}));

router.post("/logout", requireStaff, handle("sign-out", async (req, res) => {
  await signOut(req, res);
  res.sendStatus(204);
}));

router.post("/sessions/revoke-all", requireStaff, handle("revoking staff sessions", async (req, res) => {
  const { code, staff_id: staffId } = req.body ?? {};
  const targetStaffId = typeof staffId === "string" && staffId.trim() ? staffId.trim() : null;
  if (targetStaffId && targetStaffId !== req.staff.id && req.staff.role !== "admin") {
    return res.status(403).json({ error: "Only an admin can revoke another staff member's sessions.", code: "admin_only" });
  }
  const result = await revokeAllSessions(req.staff, { targetStaffId, code });
  if (result === "step_up_required") {
    return res.status(403).json({ error: "Enter a fresh 6-digit authenticator code to confirm.", code: "step_up_required" });
  }
  if (result === "missing") return notFound(res);
  if (result.self) clearCookie(res);
  res.json({ ok: true, revoked: result.revokedCount });
}));

router.get("/audit-events", requireStaff, requireAdmin, handle("audit log", async (req, res) => {
  const [limit, offset] = [wholeNumber(req.query.limit, 50), wholeNumber(req.query.offset, 0)];
  if (!(limit >= 1 && limit <= 100) || !(offset >= 0)) {
    return res.status(400).json({ error: "Unknown page parameters." });
  }
  const action = typeof req.query.action === "string" && /^[a-z_]{1,64}$/.test(req.query.action) ? req.query.action : null;
  const targetId = typeof req.query.target_id === "string" && req.query.target_id.trim().length <= 255 ? req.query.target_id.trim() : null;
  res.json(await reports.listAuditEvents({ limit, offset, action, targetId }));
}));

const wholeNumber = (value, fallback) => (value === undefined ? fallback : /^\d{1,9}$/.test(value) ? Number(value) : NaN);

router.get("/reports", requireStaff, handle("report list", async (req, res) => {
  const { status = "open" } = req.query;
  const [limit, offset] = [wholeNumber(req.query.limit, 50), wholeNumber(req.query.offset, 0)];
  if (!["open", "closed"].includes(status) || !(limit >= 1 && limit <= 100) || !(offset >= 0)) {
    return res.status(400).json({ error: "Unknown filter or page." });
  }
  res.json(await reports.list({ closed: status === "closed", limit, offset }));
}));

router.get("/reports/:id", requireStaff, handle("report", async (req, res) => {
  const report = await reports.view(req.params.id, req.staff);
  report ? res.json(report) : notFound(res);
}));

router.get("/reports/:id/photo", requireStaff, handle("reported photo", async (req, res) => {
  const photo = await reports.viewPhoto(req.params.id, req.staff);
  if (!photo) return notFound(res);
  res.set({
    "Content-Type": photo.content_type,
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
  }).send(photo.data);
}));

router.post("/reports/:id/resolve", requireStaff, handle("closing a report", async (req, res) => {
  const { outcome, note = "" } = req.body ?? {};
  if (!reports.OUTCOMES.includes(outcome) || typeof note !== "string" || note.trim().length > 1000) {
    return res.status(400).json({ error: "Choose an outcome and keep the note under 1,000 characters." });
  }
  const result = await reports.resolve(req.params.id, req.staff, { outcome, note: note.trim() });
  if (result === "missing") return notFound(res);
  if (result === "closed") return res.status(409).json({ error: "This report is already closed.", code: "already_closed" });
  res.json({ ok: true });
}));

const accountAction = (action) => handle(action, async (req, res) => {
  const { note, days, code } = req.body ?? {};
  if (typeof note !== "string" || !note.trim() || note.trim().length > 1000) {
    return res.status(400).json({ error: "Give a reason of up to 1,000 characters." });
  }
  if (action === "suspend" && !accounts.SUSPENSION_DAYS.includes(days)) {
    return res.status(400).json({ error: "Choose how long the suspension lasts." });
  }
  const result = await accounts.act(req.app.get("socketio"), req.params.id, req.staff, action, {
    note: note.trim(), days: action === "suspend" ? days : null, code,
  });
  if (result === "missing") return notFound(res);
  if (result === "step_up_required") {
    return res.status(403).json({ error: "Enter a fresh 6-digit authenticator code to confirm this action.", code: "step_up_required" });
  }
  if (result === "conflict") {
    return res.status(409).json({ error: "The account has changed, so this no longer applies. Reload the report.", code: "status_conflict" });
  }
  res.json({ ok: true });
});
router.post("/reports/:id/assign", requireStaff, handle("assign report", async (req, res) => {
  const caseStatus = typeof req.body?.case_status === "string" ? req.body.case_status : "in_review";
  const assignToSelf = req.body?.assign_to_self !== false;
  const result = await reports.assign(req.params.id, req.staff, { caseStatus, assignToSelf });
  if (result === "invalid") return res.status(400).json({ error: "Choose open, in_review, or escalated." });
  if (result === "missing") return notFound(res);
  if (result === "closed") return res.status(409).json({ error: "This report is already closed.", code: "already_closed" });
  res.json({ ok: true });
}));

router.post("/reports/:id/purge-evidence", requireStaff, requireAdmin, handle("purge evidence", async (req, res) => {
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
  const result = await reports.purgeEvidence(req.params.id, req.staff, { code: req.body?.code, note });
  if (result === "missing") return notFound(res);
  if (result === "still_open") return res.status(409).json({ error: "Close the report before purging its evidence.", code: "report_still_open" });
  if (result === "step_up_required") {
    return res.status(403).json({ error: "Enter a fresh 6-digit authenticator code to purge evidence.", code: "step_up_required" });
  }
  res.json({ ok: true });
}));

router.get("/moderation", requireStaff, handle("list moderation queue", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "pending";
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  res.json(await moderation.listModerationQueue({ status, limit, offset }));
}));

router.post("/moderation/:id/decision", requireStaff, handle("moderation decision", async (req, res) => {
  const decision = typeof req.body?.decision === "string" ? req.body.decision : "";
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
  const result = await moderation.decideModerationItem(req.params.id, req.staff, { decision, note });
  if (result === "invalid") return res.status(400).json({ error: "Choose approved, quarantined, or removed." });
  if (result === "missing") return notFound(res);
  res.json({ ok: true });
}));

router.get("/members/search", requireStaff, handle("search members", async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  res.json(await moderation.searchMembers({ queryText: q, limit, staff: req.staff }));
}));

router.get("/appeals", requireStaff, handle("list appeals", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "open";
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  res.json(await moderation.listAppeals({ status, limit, offset }));
}));

router.post("/appeals/:id/decide", requireStaff, handle("decide appeal", async (req, res) => {
  const decision = typeof req.body?.decision === "string" ? req.body.decision : "";
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
  const result = await moderation.decideAppeal(req.app.get("socketio"), req.params.id, req.staff, {
    decision,
    note,
    code: req.body?.code,
  });
  if (result === "invalid") return res.status(400).json({ error: "Choose upheld or overturned." });
  if (result === "missing") return notFound(res);
  if (result === "closed") return res.status(409).json({ error: "This appeal is already closed.", code: "already_closed" });
  if (result === "forbidden") return res.status(403).json({ error: "Only admins may overturn account suspensions or bans.", code: "admin_required" });
  if (result === "step_up_required") {
    return res.status(403).json({ error: "Enter a fresh 6-digit authenticator code to overturn an account decision.", code: "step_up_required" });
  }
  res.json({ ok: true });
}));

router.post("/reports/:id/suspend", requireStaff, accountAction("suspend"));
router.post("/reports/:id/ban", requireStaff, requireAdmin, accountAction("ban"));
router.post("/reports/:id/reinstate", requireStaff, requireAdmin, accountAction("reinstate"));
router.get("/ai-metrics", requireStaff, requireAdmin, handle("ai-metrics", async (req, res) => {
  res.json(await aiTelemetry.getAggregateMetrics(req.query.hours));
}));

module.exports = { router };
