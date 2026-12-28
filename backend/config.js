// Central, validated configuration. Every other module reads settings from here,
// never from process.env directly, so a bad deployment fails at boot with a clear
// message instead of misbehaving at runtime.

const path = require("path");
const { isLocalDatabase } = require("./dbSafety");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const env = process.env;
const isProduction = env.NODE_ENV === "production" || !!env.RENDER;

const list = (value) =>
  (value || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);

const errors = [];
const warnings = [];

const jwtSecret = env.JWT_SECRET || "";
if (!jwtSecret) errors.push("JWT_SECRET is required");
else if (isProduction && jwtSecret.length < 32) errors.push("JWT_SECRET must be at least 32 characters in production");

if (!env.DATABASE_URL) errors.push("DATABASE_URL is required");

// Origins allowed to call the API / open sockets from a browser. Native apps send no Origin.
const corsOrigins = list(env.CORS_ORIGIN || (isProduction
  ? "https://real-time-chat-app-tau-six.vercel.app,https://real-time-chat-app-odrw.vercel.app"
  : ""));
if (corsOrigins.length === 0 && isProduction) {
  warnings.push("CORS_ORIGIN is not set: browsers from any origin can call this API. Set it to your web app URL(s).");
}

// Public demo sessions are explicitly enabled by the operator. Demo profiles and
// interactions use a separate audience from real members on the same service.
function resolveDemoLogin(e, production) {
  const requested = e.DEMO_LOGIN_ENABLED === "true";
  if (!requested) return { enabled: false, requested, blocked: false };
  return { enabled: true, requested, blocked: false };
}
const demoLogin = resolveDemoLogin(env, isProduction);

// Production can run without an email provider. Verification is optional in that mode;
// never mark an unverified address as verified. An explicit true still requires delivery.
const mailConfigured = !!(env.RESEND_API_KEY && env.MAIL_FROM);
const requireEmailVerification = env.REQUIRE_EMAIL_VERIFICATION === "false" ? false
  : env.REQUIRE_EMAIL_VERIFICATION === "true" ? true
    : isProduction ? mailConfigured : true;
if (isProduction && requireEmailVerification && !mailConfigured) {
  errors.push("RESEND_API_KEY and MAIL_FROM are required when REQUIRE_EMAIL_VERIFICATION=true in production");
}

// The staff API (see admin/) exists only when both values are set.
const adminOrigin = (env.ADMIN_ORIGIN || "").trim().replace(/\/$/, "");
const adminTotpKey = env.ADMIN_TOTP_KEY || "";
if (adminOrigin && !adminTotpKey) errors.push("ADMIN_TOTP_KEY is required when ADMIN_ORIGIN is set");
if (adminTotpKey && !adminOrigin) errors.push("ADMIN_ORIGIN is required when ADMIN_TOTP_KEY is set");
if (adminTotpKey && adminTotpKey.length < 32) errors.push("ADMIN_TOTP_KEY must be at least 32 characters");
if (isProduction && adminOrigin && !adminOrigin.startsWith("https://")) errors.push("ADMIN_ORIGIN must start with https:// in production");
// A button that signs in as an admin with no password or code, for trying the dashboard on your own computer.
// Refused wherever real members could be behind it.
const adminDemoLogin = env.ADMIN_DEMO_LOGIN === "true";
if (adminDemoLogin && (isProduction || !adminTotpKey || !isLocalDatabase(env.DATABASE_URL) || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(adminOrigin))) {
  errors.push("ADMIN_DEMO_LOGIN works only in development, with ADMIN_ORIGIN and DATABASE_URL both on this computer");
}

const config = {
  isProduction,
  requireEmailVerification,
  port: parseInt(env.PORT, 10) || 3000,
  databaseUrl: env.DATABASE_URL,
  jwtSecret,
  corsOrigins,
  // true = any origin (only when CORS_ORIGIN is unset). Cookie sessions are never allowed in that mode.
  corsOpen: corsOrigins.length === 0,
  trustProxy: env.TRUST_PROXY ? parseInt(env.TRUST_PROXY, 10) || 1 : env.RENDER ? 1 : 0,
  cookie: {
    name: "dateza_session",
    // First-party cookie set through the Vercel proxy, so Lax is enough and
    // is not subject to third-party-cookie blocking.
    sameSite: "lax",
    secure: isProduction,
  },
  webSessionDays: parseInt(env.WEB_SESSION_DAYS, 10) || 7,
  nativeSessionDays: parseInt(env.NATIVE_SESSION_DAYS, 10) || 30,
  socketTicketSeconds: 30,
  demoLoginEnabled: demoLogin.enabled,
  admin: { enabled: !!(adminOrigin && adminTotpKey), origin: adminOrigin, totpKey: adminTotpKey, demoLogin: adminDemoLogin },
  logLevel: env.LOG_LEVEL || "info",
};

config.validate = () => {
  for (const w of warnings) console.warn(JSON.stringify({ level: "warn", msg: w }));
  if (errors.length) {
    throw new Error("Invalid configuration:\n - " + errors.join("\n - "));
  }
};

config.resolveDemoLogin = resolveDemoLogin;

module.exports = config;
