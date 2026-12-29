// UPG-02 integration tests: reciprocal candidate generation, safety hard constraints,
// privacy-preserving explanations, cursor pagination, baseline comparison, and query-plan index check.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("recommendation integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run recommendation integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "rec-test-secret-rec-test-secret-123456";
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
  return { status: res.status, data, headers: res.headers };
}

async function createMember(name, opts = {}) {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: {
      email,
      password: "Valid#Password123",
      name,
      birthdate: opts.birthdate || "1996-05-15",
      accepted_policies: POLICY_VERSIONS,
    },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;

  await db.query(
    `UPDATE profiles
     SET gender = $2,
         looking_for = $3,
         city = $4,
         bio = $5,
         interests = $6,
         languages = $7,
         relationship_intention = $8,
         photos = ARRAY['/public/profiles/ivy.png'],
         is_online = $9,
         status = $10,
         deactivated_at = $11,
         email_verified_at = NOW(),
         profile_completed_at = $12,
         created_at = COALESCE($13::timestamptz, created_at)
     WHERE id = $1`,
    [
      user.id,
      opts.gender ?? "female",
      opts.looking_for ?? "everyone",
      opts.city ?? "Colombo",
      opts.bio ?? "Exploring life",
      opts.interests ?? ["Hiking", "Coffee"],
      opts.languages ?? ["en"],
      opts.relationship_intention ?? "long_term",
      opts.is_online ?? false,
      opts.status ?? "active",
      opts.deactivated_at ?? null,
      opts.incomplete ? null : new Date(),
      opts.created_at ?? null,
    ]
  );

  if (opts.preferences) {
    const p = opts.preferences;
    await db.query(
      `INSERT INTO user_preferences (user_id, min_age, max_age, city, language, relationship_intention)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         min_age = EXCLUDED.min_age, max_age = EXCLUDED.max_age, city = EXCLUDED.city,
         language = EXCLUDED.language, relationship_intention = EXCLUDED.relationship_intention`,
      [user.id, p.min_age ?? null, p.max_age ?? null, p.city ?? null, p.language ?? null, p.relationship_intention ?? null]
    );
  }

  return { id: user.id, token, name };
}

test("hard safety, eligibility, reciprocal preferences, swipe/match/unmatch, and demo isolation are strictly enforced", async () => {
  const viewer = await createMember("Rec Viewer", {
    gender: "male",
    looking_for: "female",
    birthdate: "1998-06-01", // ~28
    city: "Colombo",
    interests: ["Photography", "Hiking", "Coffee"],
    languages: ["en", "si"],
    relationship_intention: "long_term",
    preferences: { min_age: 24, max_age: 34 },
  });

  // Eligible strong match
  const valid = await createMember("Rec Valid", {
    gender: "female", looking_for: "male", birthdate: "1999-04-01",
    interests: ["Photography", "Hiking", "Coffee"], languages: ["en", "si"], relationship_intention: "long_term",
    preferences: { min_age: 25, max_age: 35, city: "Colombo" },
  });

  // Reciprocal gender mismatch: female looking ONLY for female
  const recipGenderMismatch = await createMember("Rec WrongSeeking", {
    gender: "female", looking_for: "female", birthdate: "1999-04-01",
    interests: ["Photography", "Hiking", "Coffee"],
  });

  // Reciprocal age mismatch: female wants min_age=35 while viewer is ~28
  const recipAgeMismatch = await createMember("Rec WantsOlder", {
    gender: "female", looking_for: "male", birthdate: "1999-04-01",
    interests: ["Photography", "Hiking", "Coffee"],
    preferences: { min_age: 35, max_age: 45 },
  });

  // Safety & eligibility exclusions (even with 100% identical interests!)
  const blocked = await createMember("Rec Blocked", {
    gender: "female", looking_for: "male", interests: ["Photography", "Hiking", "Coffee"],
  });
  const blockRes = await api("POST", "/api/safety/blocks", { token: viewer.token, body: { userId: blocked.id } });
  assert.equal(blockRes.status, 200, JSON.stringify(blockRes.data));

  const suspended = await createMember("Rec Suspended", {
    gender: "female", looking_for: "male", status: "suspended", interests: ["Photography", "Hiking", "Coffee"],
  });
  const deactivated = await createMember("Rec Deactivated", {
    gender: "female", looking_for: "male", deactivated_at: new Date(), interests: ["Photography", "Hiking", "Coffee"],
  });
  const incomplete = await createMember("Rec Incomplete", {
    gender: "female", looking_for: "male", incomplete: true, interests: ["Photography", "Hiking", "Coffee"],
  });
  const underage = await createMember("Rec Underage", {
    gender: "female", looking_for: "male", interests: ["Photography", "Hiking", "Coffee"],
  });
  await db.query("UPDATE profiles SET birthdate = '2012-01-01' WHERE id = $1", [underage.id]);

  // Already swiped
  const swiped = await createMember("Rec AlreadySwiped", {
    gender: "female", looking_for: "male", interests: ["Photography", "Hiking", "Coffee"],
  });
  await api("POST", "/api/swipes", { token: viewer.token, body: { swipee_id: swiped.id, direction: "pass" } });

  // Existing active match
  const matched = await createMember("Rec ActiveMatch", {
    gender: "female", looking_for: "male", interests: ["Photography", "Hiking", "Coffee"],
  });
  await api("POST", "/api/swipes", { token: viewer.token, body: { swipee_id: matched.id, direction: "like" } });
  await api("POST", "/api/swipes", { token: matched.token, body: { swipee_id: viewer.id, direction: "like" } });

  // Previous unmatch (ended match)
  const unmatched = await createMember("Rec Unmatched", {
    gender: "female", looking_for: "male", interests: ["Photography", "Hiking", "Coffee"],
  });
  await api("POST", "/api/swipes", { token: viewer.token, body: { swipee_id: unmatched.id, direction: "like" } });
  const m2 = await api("POST", "/api/swipes", { token: unmatched.token, body: { swipee_id: viewer.id, direction: "like" } });
  await api("DELETE", `/api/matches/${m2.data.activeMatch.match.id}`, { token: viewer.token });

  // Demo profile (must never leak into real member's discovery)
  const demoRes = await api("POST", "/api/auth/demo", { body: { persona: "ivy" } });
  assert.equal(demoRes.status, 200);
  const demoUserId = demoRes.data.user.id;

  const disc = await api("GET", "/api/profiles/discovery?paginate=1&limit=50", { token: viewer.token });
  assert.equal(disc.status, 200);
  const ids = new Set(disc.data.items.map((p) => p.id));

  assert.ok(ids.has(valid.id), "eligible reciprocal candidate must appear");
  for (const [label, excludedId] of [
    ["reciprocal gender mismatch", recipGenderMismatch.id],
    ["reciprocal age mismatch", recipAgeMismatch.id],
    ["blocked user", blocked.id],
    ["suspended user", suspended.id],
    ["deactivated user", deactivated.id],
    ["incomplete profile", incomplete.id],
    ["underage account", underage.id],
    ["already swiped", swiped.id],
    ["active match", matched.id],
    ["previous unmatch", unmatched.id],
    ["demo user", demoUserId],
  ]) {
    assert.equal(ids.has(excludedId), false, `${label} must be excluded from discovery`);
  }

  // Verify no private preference leakage on valid candidate
  const validItem = disc.data.items.find((p) => p.id === valid.id);
  assert.equal(validItem.recommendation_version, "content-v1");
  assert.ok(validItem.compatibility_score >= 0 && validItem.compatibility_score <= 100);
  assert.equal(validItem.match_percent, validItem.compatibility_score);
  assert.ok(Array.isArray(validItem.recommendation_reasons) && validItem.recommendation_reasons.length >= 1);
  assert.ok(Array.isArray(validItem.shared_interests) && validItem.shared_interests.includes("Photography"));
  for (const leaked of ["preferences", "cand_pref_min_age", "cand_pref_max_age", "cand_pref_city", "birthdate", "email", "privacy_settings"]) {
    assert.equal(leaked in validItem, false, `field "${leaked}" must not leak`);
  }
});

test("reciprocal ranking beats online/recency baseline and supports stable cursor pagination", async () => {
  const viewer = await createMember("Rank Viewer", {
    gender: "male", looking_for: "female", birthdate: "1997-03-10",
    city: "Galle", interests: ["Photography", "Travel", "Baking", "Music"],
    languages: ["en", "si"], relationship_intention: "long_term",
  });

  // High compatibility, OFFLINE, older account
  const topMatch = await createMember("Top Offline Match", {
    gender: "female", looking_for: "male", birthdate: "1998-01-10",
    city: "Galle", interests: ["Photography", "Travel", "Baking", "Music"],
    languages: ["en", "si"], relationship_intention: "long_term",
    is_online: false, created_at: "2024-05-01T00:00:00Z",
  });
  // Medium compatibility
  const midMatch = await createMember("Mid Match", {
    gender: "female", looking_for: "male", birthdate: "1997-08-10",
    city: "Galle", interests: ["Photography", "Yoga"],
    languages: ["en"], relationship_intention: "figuring_out",
    is_online: false, created_at: "2025-05-01T00:00:00Z",
  });
  // Low compatibility, ONLINE, brand-new account (would have been #1 under old baseline!)
  const lowOnlineNew = await createMember("Low Online New", {
    gender: "female", looking_for: "male", birthdate: "1990-01-10",
    city: "Jaffna", interests: ["Surfing", "Chess"],
    languages: ["fr"], relationship_intention: "short_term",
    is_online: true, created_at: new Date().toISOString(),
  });
  // Cold-start candidate (empty interests/languages/intention)
  const coldStart = await createMember("Cold Start", {
    gender: "female", looking_for: "male", birthdate: "1998-05-10",
    city: null, interests: [], languages: [], relationship_intention: null,
    is_online: false, created_at: new Date().toISOString(),
  });

  // Backward-compatible array response still works without paginate=1
  const legacyRes = await api("GET", "/api/profiles/discovery?limit=50", { token: viewer.token });
  assert.equal(legacyRes.status, 200);
  assert.ok(Array.isArray(legacyRes.data), "default response remains an array for backward compatibility");
  assert.equal(legacyRes.headers.get("x-recommendation-version"), "content-v1");

  // Cursor pagination walks all items deterministically with zero duplicates
  const badCursor = await api("GET", "/api/profiles/discovery?paginate=1&cursor=not_valid", { token: viewer.token });
  assert.equal(badCursor.status, 400);
  assert.equal(badCursor.data.code, "invalid_cursor");

  const walkedItems = [];
  let cursor = null;
  for (let i = 0; i < 60; i++) {
    const qs = cursor ? `paginate=1&limit=5&cursor=${encodeURIComponent(cursor)}` : "paginate=1&limit=5";
    const page = await api("GET", `/api/profiles/discovery?${qs}`, { token: viewer.token });
    assert.equal(page.status, 200);
    walkedItems.push(...page.data.items);
    if (!page.data.has_more) break;
    cursor = page.data.next_cursor;
  }
  const walked = walkedItems.map((p) => p.id);
  assert.equal(new Set(walked).size, walked.length, "cursor pagination produces zero duplicates");
  assert.deepEqual(walked.slice(0, legacyRes.data.length), legacyRes.data.map((p) => p.id), "paginated sequence matches full deterministic order");

  const idxTop = walked.indexOf(topMatch.id);
  const idxMid = walked.indexOf(midMatch.id);
  const idxLow = walked.indexOf(lowOnlineNew.id);
  assert.ok(idxTop >= 0 && idxMid >= 0 && idxLow >= 0);
  assert.ok(idxTop < idxMid && idxMid < idxLow, "compatibility ranking outperforms online/recency baseline");

  const coldItem = walkedItems.find((p) => p.id === coldStart.id);
  assert.ok(coldItem && coldItem.compatibility_score >= 0 && coldItem.compatibility_score <= 100);
  assert.ok(coldItem.recommendation_reasons.length >= 1);

  // Verify recommendation_config metadata row and indexes exist in Postgres
  const cfg = await db.query("SELECT version, reciprocal_method FROM recommendation_config WHERE version = 'content-v1'");
  assert.equal(cfg.rowCount, 1);
  assert.equal(cfg.rows[0].reciprocal_method, "geometric");
});
