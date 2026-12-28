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

// ---- routes ------------------------------------------------------------------------------------

const config = require("../config");
const writing = require("../ai/writing");
const real = { ...writing };
const BIOS = [{ style: "funny", text: "F" }, { style: "sincere", text: "I" }, { style: "short", text: "S" }];
let asked;
test.beforeEach(() => {
  asked = [];
  writing.bios = async (input) => { asked.push(input); return BIOS; };
  writing.openers = async (input) => { asked.push(input); return ["a", "b", "c"]; };
});
test.after(() => Object.assign(writing, real));

async function member({ eligible = true, interests = [], languages = [] } = {}) {
  const res = await call(null, "POST", "/api/auth/register", {
    email: `ai-${crypto.randomUUID()}@example.com`, password: "Str0ng#Pass-ai1", name: "Nobody", birthdate: "1990-06-15", accepted_policies: POLICY_VERSIONS,
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const { id } = res.data.user;
  if (eligible) {
    await db.query("UPDATE profiles SET email_verified_at = now(), profile_completed_at = now(), interests = $2, languages = $3 WHERE id = $1", [id, interests, languages]);
  }
  return { id, token: res.data.token };
}
async function matched(a, b) {
  const id = crypto.randomUUID();
  const [first, second] = [a.id, b.id].sort();
  await db.query("INSERT INTO matches (id, user_a, user_b, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')", [id, first, second]);
  return id;
}
const askBio = (m, body = { answers: ["Hiking", ""] }) => call(m.token, "POST", "/api/ai/bio", body);
const askOpeners = (m, match_id) => call(m.token, "POST", "/api/ai/icebreakers", { match_id });

test("bio help works during sign-up and uses interests only once they are confirmed", async () => {
  const m = await member({ eligible: false });
  await db.query("UPDATE profiles SET interests = '{Tacos}' WHERE id = $1", [m.id]);
  const first = await askBio(m, { answers: [" Hiking ", ""], bio: " Hi " });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data, { suggestions: BIOS });
  assert.deepEqual(asked[0], { answers: ["Hiking", ""], bio: "Hi", interests: [] });
  assert.equal((await call(m.token, "PATCH", "/api/onboarding/interests", { interests: ["Tea"] })).status, 200);
  await askBio(m);
  assert.deepEqual(asked[1].interests, ["Tea"]);
});

test("bio help checks what it is given before counting a request", async () => {
  const m = await member();
  for (const body of [
    {}, { answers: ["", " "] }, { answers: ["a"] }, { answers: ["a", "b", "c"] }, { answers: ["a", 5] },
    { answers: ["x".repeat(301), ""] }, { answers: ["a", ""], bio: "x".repeat(1001) }, { answers: ["a", ""], bio: 5 },
  ]) {
    const res = await askBio(m, body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(res.data.code, "invalid_answers");
  }
  assert.equal(await used("app"), 0);
  assert.equal((await askBio(m, { answers: ["", ""], bio: "I hike" })).status, 200, "the current bio alone is enough");
});

test("icebreakers send interests and shared languages only", async () => {
  const many = Array.from({ length: 20 }, (_, i) => `i${i}`);
  const a = await member({ interests: many, languages: ["si", "en"] });
  const b = await member({ interests: ["Tea"], languages: ["en", "ta"] });
  const matchId = await matched(a, b);
  const res = await askOpeners(a, matchId);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.deepEqual(res.data, { suggestions: ["a", "b", "c"] });
  assert.deepEqual(asked, [{ mine: many.slice(0, 15), theirs: ["Tea"], languages: ["en"] }]);
  await askOpeners(b, matchId);
  assert.deepEqual([asked[1].mine, asked[1].theirs], [["Tea"], many.slice(0, 15)], "each side sees it their way round");
});

test("icebreakers need an active match the member belongs to", async () => {
  const [a, b, outsider] = [await member(), await member(), await member()];
  const matchId = await matched(a, b);
  assert.equal((await askOpeners(outsider, matchId)).status, 404);
  assert.equal((await askOpeners(a, undefined)).status, 404);
  assert.equal((await askOpeners(a, { x: 1 })).status, 404);
  await db.query("INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)", [b.id, a.id]);
  assert.equal((await askOpeners(a, matchId)).status, 404);
  await db.query("DELETE FROM user_blocks WHERE blocker_id = $1", [b.id]);
  await db.query("UPDATE profiles SET status = 'banned' WHERE id = $1", [b.id]);
  assert.equal((await askOpeners(a, matchId)).status, 404, "nothing about a banned member is used");
  await db.query("UPDATE profiles SET status = 'active' WHERE id = $1", [b.id]);
  await db.query("UPDATE matches SET ended_at = now() WHERE id = $1", [matchId]);
  assert.equal((await askOpeners(a, matchId)).status, 404);
  assert.equal(await used("app"), 0);
  assert.equal(asked.length, 0);
  assert.equal((await askOpeners(await member({ eligible: false }), matchId)).status, 403);
});

test("limits, failures, no session and no key", async () => {
  const m = await member();
  assert.equal((await call(null, "POST", "/api/ai/bio", { answers: ["a", ""] })).status, 401);
  assert.deepEqual((await call(m.token, "GET", "/api/ai/status")).data, { enabled: true });

  await setUsed(`member:${m.id}`, 9);
  assert.equal((await askBio(m)).status, 200);
  const over = await askBio(m);
  assert.deepEqual([over.status, over.data.code], [429, "ai_limit"]);
  assert.match(over.data.error, /You have used today's/);

  const other = await member();
  await db.query("UPDATE ai_usage SET used = 500 WHERE scope = 'app'");
  assert.match((await askBio(other)).data.error, /used up for today/);

  await db.query("DELETE FROM ai_usage");
  writing.bios = async () => { throw Object.assign(new Error("no"), { code: "ai_failed" }); };
  const failed = await askBio(other);
  assert.deepEqual([failed.status, failed.data.code], [502, "ai_failed"]);
  assert.equal(await used("app"), 1, "a failed call may still have cost money");

  config.ai.enabled = false;
  try {
    assert.deepEqual((await call(m.token, "GET", "/api/ai/status")).data, { enabled: false });
    const off = await askBio(m);
    assert.deepEqual([off.status, off.data.code], [503, "ai_off"]);
  } finally {
    config.ai.enabled = true;
  }
});
