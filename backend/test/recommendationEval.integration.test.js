// UPG-03 integration tests: consent-aware event collection, duplicate prevention,
// demo/real separation, authoritative outcome hooks (like/pass/super/match/block/unmatch),
// retention purge, user deletion cascade, account export, and model governance lifecycle.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("recommendation evaluation integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-03 integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "eval-test-secret-eval-test-secret-123456";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.DEMO_LOGIN_ENABLED = "true";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { purgeExpiredRecommendationEvents } = require("../recommendationEvents");
const { purgeExpiredDeletions } = require("../accountLifecycle");
const gov = require("../modelGovernance");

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

async function api(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, data };
}

async function createEligible(name, gender = "female", lookingFor = "everyone") {
  const password = "Valid#Password123";
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: { email, password, name, birthdate: "1996-05-15", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Test bio',
         interests = ARRAY['Hiking', 'Photography'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, token, password };
}

test("recommendation events validate payloads, prevent duplicates, respect consent, separate demo from real, and record authoritative outcomes", async () => {
  const alice = await createEligible("Eval Alice", "female", "male");
  const bob = await createEligible("Eval Bob", "male", "female");
  const carol = await createEligible("Eval Carol", "female", "male");

  // 1. Private chat text and spoofed outcome types rejected with 400
  const badChat = await api("POST", "/api/profiles/recommendation-events", {
    token: alice.token,
    body: { events: [{ event_type: "impression", candidate_id: bob.id, message: "secret chat" }] },
  });
  assert.equal(badChat.status, 400);
  const badSpoof = await api("POST", "/api/profiles/recommendation-events", {
    token: alice.token,
    body: { events: [{ event_type: "mutual_match", candidate_id: bob.id }] },
  });
  assert.equal(badSpoof.status, 400);

  // 2. Valid impression recorded & duplicate event_key suppressed
  const imp1 = await api("POST", "/api/profiles/recommendation-events", {
    token: alice.token,
    body: {
      events: [
        { schema_version: "1", event_key: "imp:alice:bob:1", event_type: "impression", candidate_id: bob.id, recommendation_version: "content-v1", rank_position: 0, compatibility_score: 92 },
      ],
    },
  });
  assert.equal(imp1.status, 202);
  assert.equal(imp1.data.recorded, 1);
  assert.equal(imp1.data.data_source, "real");

  const impDup = await api("POST", "/api/profiles/recommendation-events", {
    token: alice.token,
    body: {
      events: [
        { schema_version: "1", event_key: "imp:alice:bob:1", event_type: "impression", candidate_id: bob.id, recommendation_version: "content-v1", rank_position: 0, compatibility_score: 92 },
      ],
    },
  });
  assert.equal(impDup.status, 202);
  assert.equal(impDup.data.recorded, 0);
  assert.equal(impDup.data.deduplicated, 1);

  // 3. Authoritative server outcomes: like + mutual_match + unmatch + block
  const s1 = await api("POST", "/api/swipes", {
    token: alice.token,
    body: { swipee_id: bob.id, direction: "like", recommendation_version: "content-v1", rank_position: 0, compatibility_score: 92 },
  });
  assert.equal(s1.status, 200);
  const s2 = await api("POST", "/api/swipes", {
    token: bob.token,
    body: { swipee_id: alice.id, direction: "like", recommendation_version: "content-v1", rank_position: 1, compatibility_score: 92 },
  });
  assert.equal(s2.status, 200);
  const matchId = s2.data.activeMatch.match.id;

  const unmatchRes = await api("DELETE", `/api/matches/${matchId}`, { token: alice.token });
  assert.equal(unmatchRes.status, 204);

  const blockRes = await api("POST", "/api/safety/blocks", { token: bob.token, body: { userId: carol.id } });
  assert.equal(blockRes.status, 200);

  const aliceEvents = (await db.query(
    "SELECT event_type, data_source FROM recommendation_events WHERE actor_id = $1 ORDER BY id ASC",
    [alice.id]
  )).rows;
  const aliceTypes = aliceEvents.map((r) => r.event_type);
  assert.ok(aliceTypes.includes("impression"));
  assert.ok(aliceTypes.includes("like"));
  assert.ok(aliceTypes.includes("mutual_match"));
  assert.ok(aliceTypes.includes("unmatch"));
  assert.ok(aliceEvents.every((r) => r.data_source === "real"));

  const bobBlock = (await db.query(
    "SELECT event_type, data_source FROM recommendation_events WHERE actor_id = $1 AND event_type = 'block'",
    [bob.id]
  )).rows;
  assert.equal(bobBlock.length, 1);
  assert.equal(bobBlock[0].data_source, "real");

  // 4. Consent opt-out stops recording new events immediately
  const optOut = await api("PATCH", "/api/account/privacy", {
    token: carol.token,
    body: { recommendation_personalization: false },
  });
  assert.equal(optOut.status, 200);
  assert.equal(optOut.data.privacy_settings.recommendation_personalization, false);

  const skippedImp = await api("POST", "/api/profiles/recommendation-events", {
    token: carol.token,
    body: { events: [{ event_type: "impression", candidate_id: alice.id }] },
  });
  assert.equal(skippedImp.status, 202);
  assert.equal(skippedImp.data.recorded, 0);
  assert.equal(skippedImp.data.skipped_reason, "consent_disabled");

  const carolRows = (await db.query("SELECT id FROM recommendation_events WHERE actor_id = $1", [carol.id])).rows;
  assert.equal(carolRows.length, 0);

  // 5. Demo events strictly separated with data_source='demo' (never mixed with 'real')
  const demoLogin = await api("POST", "/api/auth/demo", { body: { persona: "alex" } });
  assert.equal(demoLogin.status, 200);
  const demoToken = demoLogin.data.token;
  const demoUserId = demoLogin.data.user.id;
  const demoDisc = await api("GET", "/api/profiles/discovery", { token: demoToken });
  assert.equal(demoDisc.status, 200);
  if (demoDisc.data.length > 0) {
    const demoImp = await api("POST", "/api/profiles/recommendation-events", {
      token: demoToken,
      body: { events: [{ event_type: "impression", candidate_id: demoDisc.data[0].id }] },
    });
    assert.equal(demoImp.status, 202);
    assert.equal(demoImp.data.data_source, "demo");
    const demoDbRows = (await db.query("SELECT data_source FROM recommendation_events WHERE actor_id = $1", [demoUserId])).rows;
    assert.ok(demoDbRows.length >= 1 && demoDbRows.every((r) => r.data_source === "demo"));
  }
});

test("retention purge, account export, user deletion integration, and model governance lifecycle work end-to-end", async () => {
  const userA = await createEligible("Purge Eval A", "female", "male");
  const userB = await createEligible("Purge Eval B", "male", "female");

  // Record impression
  const imp = await api("POST", "/api/profiles/recommendation-events", {
    token: userA.token,
    body: { events: [{ event_key: "imp:purge:1", event_type: "impression", candidate_id: userB.id }] },
  });
  assert.equal(imp.status, 202);

  // Account export includes own recommendation_events metadata without other members' PII
  const exp = await api("GET", "/api/account/export", { token: userA.token });
  assert.equal(exp.status, 200);
  assert.ok(Array.isArray(exp.data.recommendation_events) && exp.data.recommendation_events.length >= 1);
  assert.equal("candidate_id" in exp.data.recommendation_events[0], false, "export excludes other members' IDs");

  // Retention purge removes only expired rows
  await db.query("UPDATE recommendation_events SET expires_at = NOW() - INTERVAL '1 day' WHERE actor_id = $1", [userA.id]);
  const purgedExpired = await purgeExpiredRecommendationEvents();
  assert.ok(purgedExpired >= 1);
  assert.equal((await db.query("SELECT id FROM recommendation_events WHERE actor_id = $1", [userA.id])).rowCount, 0);

  // Re-insert event, schedule deletion, and verify purgeExpiredDeletions wipes recommendation_events
  await api("POST", "/api/profiles/recommendation-events", {
    token: userA.token,
    body: { events: [{ event_key: "imp:purge:2", event_type: "impression", candidate_id: userB.id }] },
  });
  assert.equal((await db.query("SELECT id FROM recommendation_events WHERE actor_id = $1", [userA.id])).rowCount, 1);

  const delReq = await api("POST", "/api/account/delete-request", {
    token: userA.token,
    body: { password: userA.password },
  });
  assert.equal(delReq.status, 200);
  await db.query("UPDATE profiles SET deletion_scheduled_for = NOW() - INTERVAL '1 minute' WHERE id = $1", [userA.id]);
  await purgeExpiredDeletions(io);
  assert.equal((await db.query("SELECT id FROM recommendation_events WHERE actor_id = $1 OR candidate_id = $1", [userA.id])).rowCount, 0);

  // Model governance lifecycle: register candidate -> block synthetic promotion -> allow verified promotion -> rollback -> drift snapshot
  await gov.registerCandidateModel({
    version: "logreg-test-syn",
    modelFamily: "logistic_regression",
    parameters: { weights: [0.4, 0.2, 0.15, 0.25], bias: -0.5 },
    evaluationMetadata: { safety_violation_rate: 0, real_world_verified: false },
  });
  await assert.rejects(
    () => gov.promoteModel("logreg-test-syn", { approver: "owner@dateza.app" }),
    /real-world/i
  );

  await gov.registerCandidateModel({
    version: "content-v1-tuned-verified",
    modelFamily: "weight_tuned",
    parameters: { weights: { interests: 0.35, relationship_intention: 0.25, languages: 0.15, preference_alignment: 0.25 } },
    evaluationMetadata: { safety_violation_rate: 0, real_world_verified: true },
  });
  const promoted = await gov.promoteModel("content-v1-tuned-verified", { approver: "owner@dateza.app" });
  assert.equal(promoted.status, "active");
  assert.equal(promoted.approved_by, "owner@dateza.app");

  const snap = await gov.recordDriftSnapshot({
    modelVersion: "content-v1-tuned-verified",
    dataSource: "real",
    windowStart: new Date(Date.now() - 86400000),
    windowEnd: new Date(),
    baselineMetrics: { mutual_match_rate: 0.25, safety_negative_rate: 0.01, score_mean: 65 },
    currentMetrics: { mutual_match_rate: 0.10, safety_negative_rate: 0.05, exposure_gini: 0.40, score_mean: 64, latency_p95_ms: 20, safety_violation_rate: 0 },
  });
  assert.equal(snap.drift_detected, true);

  const rolledBack = await gov.rollbackActiveModel({ targetVersion: "content-v1" });
  assert.equal(rolledBack.version, "content-v1");
  assert.equal(rolledBack.status, "active");
  const active = await gov.getActiveModel();
  assert.equal(active.version, "content-v1");
});
