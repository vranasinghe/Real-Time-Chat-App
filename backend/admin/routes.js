// The staff API. Mounted at /api/admin and used only by the dashboard in admin/.
// Answers 404 to everything until ADMIN_ORIGIN and ADMIN_TOTP_KEY are set.

const express = require("express");
const rateLimit = require("express-rate-limit");
const config = require("../config");
const logger = require("../logger");
const { fromThisComputer, requireAdmin, requireDashboard, requireStaff, setCookie, signIn, signInDemo, signOut } = require("./session");
const { cleanEmail } = require("./staff");
const accounts = require("./accounts");
const reports = require("./reports");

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
  res.json({ staff: opened.staff });
}));

// The demo admin button. config.js refuses to turn it on anywhere but a developer's own computer.
const demoAllowed = (req) => config.admin.demoLogin && fromThisComputer(req);
router.get("/demo", (req, res) => res.json({ enabled: demoAllowed(req) }));
router.post("/demo", handle("demo sign-in", async (req, res) => {
  if (!demoAllowed(req)) return notFound(res);
  const opened = await signInDemo();
  if (!opened) return res.status(403).json({ error: "The demo admin account is disabled.", code: "disabled" });
  setCookie(res, opened.token);
  res.json({ staff: opened.staff });
}));

router.get("/me", requireStaff, (req, res) => res.json({ staff: { email: req.staff.email, role: req.staff.role } }));

router.post("/logout", requireStaff, handle("sign-out", async (req, res) => {
  await signOut(req, res);
  res.sendStatus(204);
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
  photo ? res.set("Content-Type", photo.content_type).send(photo.data) : notFound(res);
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
  const { note, reason, days } = req.body ?? {};
  if (typeof note !== "string" || !note.trim() || note.trim().length > 1000) {
    return res.status(400).json({ error: "Write a note of up to 1,000 characters." });
  }
  if (action !== "reinstate" && !accounts.REASONS.includes(reason)) {
    return res.status(400).json({ error: "Choose the reason the member is told." });
  }
  if (action === "suspend" && !accounts.SUSPENSION_DAYS.includes(days)) {
    return res.status(400).json({ error: "Choose how long the suspension lasts." });
  }
  const result = await accounts.act(req.app.get("socketio"), req.params.id, req.staff, action, {
    note: note.trim(), reason: action === "reinstate" ? null : reason, days: action === "suspend" ? days : null,
  });
  if (result === "missing") return notFound(res);
  if (result === "conflict") {
    return res.status(409).json({ error: "The account has changed, so this no longer applies. Reload the report.", code: "status_conflict" });
  }
  res.json({ ok: true });
});
router.post("/reports/:id/suspend", requireStaff, accountAction("suspend"));
router.post("/reports/:id/ban", requireStaff, requireAdmin, accountAction("ban"));
router.post("/reports/:id/reinstate", requireStaff, requireAdmin, accountAction("reinstate"));

module.exports = { router };
