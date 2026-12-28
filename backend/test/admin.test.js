// Staff sign-in building blocks and configuration. No database.
process.env.DATABASE_URL ||= "postgresql://nobody@127.0.0.1:1/none";
process.env.JWT_SECRET ||= "unit-test-secret-unit-test-secret-123";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const totp = require("../admin/totp");
const { fromThisComputer } = require("../admin/session");

// RFC 6238, appendix B (SHA-1). The RFC prints 8 digits; authenticator apps show the last 6.
const RFC_SECRET = Buffer.from("12345678901234567890");
const RFC_VECTORS = [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]];

test("authenticator codes match the RFC 6238 vectors", () => {
  for (const [seconds, code] of RFC_VECTORS) assert.equal(totp.codeAt(RFC_SECRET, Math.floor(seconds / 30)), code);
});

test("a code is accepted one step early or late, and no further", () => {
  const now = 1111111111 * 1000;
  const step = Math.floor(now / 30000);
  for (const offset of [-1, 0, 1]) assert.equal(totp.matchingStep(RFC_SECRET, totp.codeAt(RFC_SECRET, step + offset), now), step + offset);
  for (const offset of [-2, 2]) assert.equal(totp.matchingStep(RFC_SECRET, totp.codeAt(RFC_SECRET, step + offset), now), null);
});

test("anything that is not six digits is refused", () => {
  for (const bad of ["", "12345", "1234567", "abcdef", null, undefined, 123456, ["123456"], "１２３４５６"]) {
    assert.equal(totp.matchingStep(RFC_SECRET, bad), null, String(bad));
  }
});

test("the setup link carries the secret in the base32 form authenticator apps read", () => {
  const link = new URL(totp.setupLink(RFC_SECRET, "staff@example.test"));
  assert.equal(link.protocol, "otpauth:");
  assert.equal(link.searchParams.get("secret"), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
});

test("a stored secret opens only with the same key and for the same staff member", () => {
  const key = "k".repeat(32);
  const sealed = totp.sealSecret(RFC_SECRET, key, "staff-1");
  assert.ok(!sealed.includes(RFC_SECRET.toString("base64")));
  assert.deepEqual(totp.openSecret(sealed, key, "staff-1"), RFC_SECRET);
  assert.throws(() => totp.openSecret(sealed, "x".repeat(32), "staff-1"));
  assert.throws(() => totp.openSecret(sealed, key, "staff-2"));
});

// Loads config.js in a fresh process, with every variable that matters set explicitly.
function adminConfig(vars) {
  const code = "const c=require('./config');c.validate();console.log(JSON.stringify(c.admin))";
  const run = spawnSync(process.execPath, ["-e", code], {
    cwd: path.join(__dirname, ".."), encoding: "utf8",
    env: {
      ...process.env, NODE_ENV: "production", RENDER: "", CORS_ORIGIN: "https://app.example.test", RESEND_API_KEY: "", MAIL_FROM: "",
      REQUIRE_EMAIL_VERIFICATION: "false", ADMIN_ORIGIN: "", ADMIN_TOTP_KEY: "", ADMIN_DEMO_LOGIN: "", ...vars,
    },
  });
  return run.status === 0 ? JSON.parse(run.stdout.trim().split("\n").pop()) : run.stderr;
}

test("the admin API is off until it is configured, and half a configuration stops the server", () => {
  const key = "k".repeat(32);
  const origin = "https://admin.example.test";
  assert.equal(adminConfig({}).enabled, false);
  assert.deepEqual(adminConfig({ ADMIN_ORIGIN: origin + "/", ADMIN_TOTP_KEY: key }), { enabled: true, origin, totpKey: key, demoLogin: false });
  assert.match(adminConfig({ ADMIN_ORIGIN: origin }), /ADMIN_TOTP_KEY/);
  assert.match(adminConfig({ ADMIN_TOTP_KEY: key }), /ADMIN_ORIGIN/);
  assert.match(adminConfig({ ADMIN_ORIGIN: origin, ADMIN_TOTP_KEY: "short" }), /at least 32/);
  assert.match(adminConfig({ ADMIN_ORIGIN: "http://admin.example.test", ADMIN_TOTP_KEY: key }), /https/);
});

test("the demo admin button works only with a local database and dashboard, and never in production", () => {
  const local = {
    NODE_ENV: "development", ADMIN_ORIGIN: "http://localhost:5174", ADMIN_TOTP_KEY: "k".repeat(32),
    DATABASE_URL: "postgresql://nobody@127.0.0.1:1/none", ADMIN_DEMO_LOGIN: "true",
  };
  assert.equal(adminConfig(local).demoLogin, true);
  assert.equal(adminConfig({ ...local, ADMIN_DEMO_LOGIN: "" }).demoLogin, false, "off unless asked for");
  for (const over of [
    { NODE_ENV: "production", ADMIN_ORIGIN: "https://localhost" },
    { RENDER: "true", ADMIN_ORIGIN: "https://localhost" },
    { DATABASE_URL: "postgresql://u@db.example.test/live" },
    { ADMIN_ORIGIN: "https://admin.example.test" },
    { ADMIN_ORIGIN: "", ADMIN_TOTP_KEY: "" },
  ]) assert.match(adminConfig({ ...local, ...over }), /ADMIN_DEMO_LOGIN works only/, JSON.stringify(over));
});

test("the demo admin button answers only this computer", () => {
  const from = (remoteAddress) => fromThisComputer({ socket: { remoteAddress } });
  for (const own of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal(from(own), true, own);
  for (const other of ["192.168.1.20", "::ffff:192.168.1.20", "10.0.0.1", "", undefined]) assert.equal(from(other), false, String(other));
});
