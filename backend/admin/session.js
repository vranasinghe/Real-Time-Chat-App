// Staff sessions. A random token in a cookie, and only its hash in the database. Nothing is decoded, so a
// member's token can never pass here.

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const db = require("../db");
const config = require("../config");
const logger = require("../logger");
const { parseCookies } = require("../session");
const { record } = require("./audit");
const { cleanEmail } = require("./staff");
const { matchingStep, openSecret, sealSecret } = require("./totp");

const DEMO_STAFF_ACCOUNTS = Object.freeze({
  admin: { key: "admin", email: "demo-admin@dateza.demo", role: "admin", label: "Admin (Demo)" },
  staff: { key: "staff", email: "demo-staff@dateza.demo", role: "moderator", label: "Staff (Demo)" },
});
const isDemoStaffEmail = (email) => typeof email === "string" && email.endsWith("@dateza.demo");

const COOKIE = "dateza_staff";
const MAX_HOURS = 8;
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);
const cookieOptions = { httpOnly: true, secure: config.isProduction, sameSite: "strict", path: "/api/admin" };
const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

// Writes must come from the dashboard itself. Browsers always send Origin on them.
const fromDashboard = (req) => req.get("x-requested-with") === "dateza-admin" && req.get("origin") === config.admin.origin;

function requireDashboard(req, res, next) {
  if (req.method === "GET" || fromDashboard(req)) return next();
  res.status(403).json({ error: "Request blocked.", code: "csrf" });
}

/** Opens a session and returns { token, staff }, or null when anything about the credentials is wrong. */
async function signIn({ email, password, code } = {}) {
  const found = typeof email === "string"
    ? (await db.query("SELECT * FROM admin_users WHERE email = $1", [cleanEmail(email)])).rows[0] : null;
  const passwordOk = await bcrypt.compare(typeof password === "string" ? password.slice(0, 1024) : "", found?.password_hash ?? DUMMY_HASH);
  if (!found) return null;
  const step = passwordOk && !found.disabled_at
    ? matchingStep(openSecret(found.totp_secret_enc, config.admin.totpKey, found.id), code) : null;
  const opened = step === null ? null : await db.withTransaction(async (q) => {
    // Claims the code. Of two requests with the same one, the second finds it already used.
    const claimed = await q(
      `UPDATE admin_users SET totp_last_step = $2
       WHERE id = $1 AND disabled_at IS NULL AND (totp_last_step IS NULL OR totp_last_step < $2)`,
      [found.id, step]
    );
    if (!claimed.rowCount) return null;
    const token = crypto.randomBytes(32).toString("base64url");
    await q("INSERT INTO admin_sessions (token_hash, staff_id) VALUES ($1, $2)", [hashToken(token), found.id]);
    await record(q, { staffId: found.id, action: "login" });
    return { token, staff: { email: found.email, role: found.role } };
  });
  if (!opened) await record(db.query, { staffId: found.id, action: "login_failed" });
  return opened;
}

/**
 * One-tap demo staff sign-in. Strictly gated on `config.demoLoginEnabled === true` (and `config.admin.enabled`).
 * Uses dedicated `@dateza.demo` accounts with unusable random passwords — never touches real staff rows.
 */
async function signInDemo(requestedRole) {
  if (!config.demoLoginEnabled || !config.admin.enabled) return null;
  const key = requestedRole === "admin" ? "admin" : requestedRole === "staff" || requestedRole === "moderator" ? "staff" : null;
  if (!key) return null;
  const spec = DEMO_STAFF_ACCOUNTS[key];
  return db.withTransaction(async (q) => {
    let row = (await q("SELECT id, email, role, disabled_at FROM admin_users WHERE email = $1", [spec.email])).rows[0];
    if (!row) {
      const id = crypto.randomUUID();
      const unusablePass = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 10);
      const secret = crypto.randomBytes(20);
      const inserted = await q(
        `INSERT INTO admin_users (id, email, password_hash, role, totp_secret_enc)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, email, role, disabled_at`,
        [id, spec.email, unusablePass, spec.role, sealSecret(secret, config.admin.totpKey, id)]
      );
      row = inserted.rows[0] || (await q("SELECT id, email, role, disabled_at FROM admin_users WHERE email = $1", [spec.email])).rows[0];
    } else if (row.disabled_at) {
      await q("UPDATE admin_users SET disabled_at = NULL WHERE id = $1", [row.id]);
    }
    const token = crypto.randomBytes(32).toString("base64url");
    await q("INSERT INTO admin_sessions (token_hash, staff_id) VALUES ($1, $2)", [hashToken(token), row.id]);
    await record(q, { staffId: row.id, action: "demo_login", note: `one-tap ${spec.role} demo` });
    return { token, staff: { email: row.email, role: row.role, is_demo: true } };
  });
}

/** Verifies and consumes a fresh single-use TOTP code inside an active transaction for step-up actions. */
async function verifyStepUpTotp(query, staffId, code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return false;
  const found = (await query("SELECT id, totp_secret_enc, disabled_at FROM admin_users WHERE id = $1 FOR UPDATE", [staffId])).rows[0];
  if (!found || found.disabled_at) return false;
  const step = matchingStep(openSecret(found.totp_secret_enc, config.admin.totpKey, found.id), code.trim());
  if (step === null) return false;
  const claimed = await query(
    `UPDATE admin_users SET totp_last_step = $2
     WHERE id = $1 AND disabled_at IS NULL AND (totp_last_step IS NULL OR totp_last_step < $2)`,
    [found.id, step]
  );
  return claimed.rowCount === 1;
}

async function revokeAllSessions(staff, { targetStaffId = null, code } = {}) {
  const targetId = targetStaffId || staff.id;
  const outcome = await db.withTransaction(async (q) => {
    const ok = await verifyStepUpTotp(q, staff.id, code);
    if (!ok) return "step_up_required";
    const exists = (await q("SELECT id, email FROM admin_users WHERE id = $1", [targetId])).rows[0];
    if (!exists) return "missing";
    const revoked = await q(
      "UPDATE admin_sessions SET revoked_at = now() WHERE staff_id = $1 AND revoked_at IS NULL RETURNING token_hash",
      [targetId]
    );
    await record(q, {
      staffId: staff.id,
      action: "sessions_revoked",
      targetId,
      note: `revoked ${revoked.rowCount} session(s) for ${exists.email}`,
    });
    return { revokedCount: revoked.rowCount, self: targetId === staff.id };
  });
  if (outcome === "step_up_required") {
    await record(db.query, { staffId: staff.id, action: "step_up_failed", targetId });
  }
  return outcome;
}

async function requireStaff(req, res, next) {
  try {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const staff = token && (await db.query(
      `UPDATE admin_sessions s SET last_seen_at = now() FROM admin_users u
       WHERE s.token_hash = $1 AND u.id = s.staff_id AND u.disabled_at IS NULL AND s.revoked_at IS NULL
         AND s.last_seen_at > now() - interval '30 minutes' AND s.created_at > now() - make_interval(hours => $2)
       RETURNING u.id, u.email, u.role`,
      [hashToken(token), MAX_HOURS]
    )).rows[0];
    if (!staff) {
      if (token) res.clearCookie(COOKIE, cookieOptions);
      return res.status(401).json({ error: "Please sign in.", code: "signed_out" });
    }
    req.staff = staff;
    req.staffTokenHash = hashToken(token);
    next();
  } catch (err) {
    logger.error("staff session check failed", err);
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
  }
}
requireStaff.policy = "staff";

// Goes after requireStaff.
function requireAdmin(req, res, next) {
  if (req.staff.role === "admin") return next();
  res.status(403).json({ error: "Only an admin can do this.", code: "admin_only" });
}
requireAdmin.policy = "admin";

async function signOut(req, res) {
  await db.withTransaction(async (q) => {
    await q("UPDATE admin_sessions SET revoked_at = now() WHERE token_hash = $1", [req.staffTokenHash]);
    await record(q, { staffId: req.staff.id, action: "logout" });
  });
  res.clearCookie(COOKIE, cookieOptions);
}

const setCookie = (res, token) => res.cookie(COOKIE, token, { ...cookieOptions, maxAge: MAX_HOURS * 60 * 60 * 1000 });
const clearCookie = (res) => res.clearCookie(COOKIE, cookieOptions);

module.exports = {
  DEMO_STAFF_ACCOUNTS,
  isDemoStaffEmail,
  requireAdmin,
  requireDashboard,
  requireStaff,
  setCookie,
  clearCookie,
  signIn,
  signInDemo,
  signOut,
  verifyStepUpTotp,
  revokeAllSessions,
};
