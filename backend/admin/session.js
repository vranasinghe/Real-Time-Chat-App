// Staff sessions. A random token in a cookie, and only its hash in the database. Nothing is decoded, so a
// member's token can never pass here.

const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const db = require("../db");
const config = require("../config");
const logger = require("../logger");
const { parseCookies } = require("../session");
const { record } = require("./audit");
const { cleanEmail, createStaff } = require("./staff");
const { matchingStep, openSecret } = require("./totp");

const COOKIE = "dateza_staff";
const MAX_HOURS = 8;
const DEMO_EMAIL = "demo-admin@example.test";
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 12);
const cookieOptions = { httpOnly: true, secure: config.isProduction, sameSite: "strict", path: "/api/admin" };
const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

// Writes must come from the dashboard itself. Browsers always send Origin on them.
const fromDashboard = (req) => req.get("x-requested-with") === "dateza-admin" && req.get("origin") === config.admin.origin;

function requireDashboard(req, res, next) {
  if (req.method === "GET" || fromDashboard(req)) return next();
  res.status(403).json({ error: "Request blocked.", code: "csrf" });
}

async function openSession(q, found, note = null) {
  const token = crypto.randomBytes(32).toString("base64url");
  await q("INSERT INTO admin_sessions (token_hash, staff_id) VALUES ($1, $2)", [hashToken(token), found.id]);
  await record(q, { staffId: found.id, action: "login", note });
  return { token, staff: { email: found.email, role: found.role } };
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
    return openSession(q, found);
  });
  if (!opened) await record(db.query, { staffId: found.id, action: "login_failed" });
  return opened;
}

/** The connection itself, not a forwarded address, which anyone can write. */
const fromThisComputer = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);

/** Signs in as the demo admin without credentials, creating the account the first time. Only for config.admin.demoLogin. */
async function signInDemo() {
  const find = async () => (await db.query("SELECT * FROM admin_users WHERE email = $1", [DEMO_EMAIL])).rows[0];
  let found = await find();
  if (!found) {
    // Two clicks at once: the second finds the account the first one made.
    await createStaff({ email: DEMO_EMAIL, role: "admin" }).catch((err) => { if (!/already exists/.test(err.message)) throw err; });
    found = await find();
  }
  return found.disabled_at ? null : db.withTransaction((q) => openSession(q, found, "demo button"));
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
    if (!staff) return res.status(401).json({ error: "Please sign in.", code: "signed_out" });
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

module.exports = { fromThisComputer, requireAdmin, requireDashboard, requireStaff, setCookie, signIn, signInDemo, signOut };
