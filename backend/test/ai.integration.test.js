// AI writing help against a real PostgreSQL database and the real Express app. The provider is never called.
// Same rules as integration.test.js: a local throwaway database only.

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("AI integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run AI integration tests against a database that is not local");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "integration-test-secret-integration-test-123";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.DEMO_LOGIN_ENABLED = "true";
for (const name of ["API_RATE_LIMIT", "AUTH_RATE_LIMIT", "REGISTER_RATE_LIMIT", "DEMO_RATE_LIMIT"]) process.env[name] = "100000";
process.env.ANTHROPIC_API_KEY = "test-key-never-used";
for (const name of ["RENDER", "RESEND_API_KEY", "AI_MODEL", "AI_DAILY_LIMIT", "AI_MEMBER_DAILY_LIMIT"]) delete process.env[name];

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const allowance = require("../ai/allowance");

let base;
test.before(async () => {
  await db.initDb();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise((r) => io.close(r));
  await db.close();
});
// The app-wide count is shared, so every test starts a new day.
test.beforeEach(() => db.query("DELETE FROM ai_usage"));

async function call(token, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const used = async (scope) => (await db.query("SELECT used FROM ai_usage WHERE scope = $1", [scope])).rows[0]?.used ?? 0;
const setUsed = (scope, n, daysAgo = 0) =>
  db.query("INSERT INTO ai_usage (scope, day, used) VALUES ($1, (now() AT TIME ZONE 'UTC')::date - $3::int, $2)", [scope, n, daysAgo]);

// ---- the daily allowance -----------------------------------------------------------------------

test("ten requests a day each, even when they arrive together", async () => {
  const results = await Promise.all(Array.from({ length: 12 }, () => allowance.take("ai-member")));
  assert.equal(results.filter((r) => r === "ok").length, 10);
  assert.equal(results.filter((r) => r === "member_limit").length, 2);
  assert.equal(await used("app"), 10, "refused requests are not counted");
  assert.equal(await allowance.take("ai-other"), "ok", "another member still has their own");
});

test("the app-wide limit stops everyone and refused requests are not counted", async () => {
  await setUsed("app", 499);
  assert.equal(await allowance.take("ai-a"), "ok");
  assert.equal(await allowance.take("ai-b"), "app_limit");
  assert.equal(await used("app"), 500);
  assert.equal(await used("member:ai-b"), 0);
});

test("a new day starts from zero and old days are removed", async () => {
  await setUsed("member:ai-a", 10, 1);
  await setUsed("app", 500, 8);
  assert.equal(await allowance.take("ai-a"), "ok");
  assert.equal((await db.query("SELECT 1 FROM ai_usage WHERE day < (now() AT TIME ZONE 'UTC')::date - 7")).rowCount, 0);
});

test("resetting a demo room does not give the app-wide allowance back", async () => {
  const login = await call(null, "POST", "/api/auth/demo", { persona: "alex" });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  assert.equal(await allowance.take(login.data.user.id), "ok");
  assert.equal((await call(login.data.token, "POST", "/api/auth/demo/reset")).status, 200);
  assert.equal(await used("app"), 1);
});
