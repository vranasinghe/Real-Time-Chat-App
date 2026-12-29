// UPG-01 security, privacy, socket revocation, account lifecycle, rate limiting,
// encryption downgrade, and demo isolation integration tests.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("security integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run security integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "security-test-secret-security-test-secret-123";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.DEMO_LOGIN_ENABLED = "true";
process.env.DEMO_MAX_ACTIVE_ROOMS = "2";
process.env.LOGIN_IP_RATE_LIMIT = "100000";
process.env.EXPORT_RATE_LIMIT = "2";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { userRoom } = require("../realtime");
const { purgeExpiredDeletions } = require("../accountLifecycle");
const { io: connect } = require("socket.io-client");

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const VALID_PUBKEY_A = "A".repeat(43);
const VALID_PUBKEY_B = "B".repeat(43);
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

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try { data = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, data, headers: res.headers };
}

async function createEligibleMember(name, { gender = "female", lookingFor = "everyone", city = "Colombo", password = "Valid#Password123" } = {}) {
  const email = `${name.toLowerCase().replace(/\s+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: {
      email,
      password,
      name,
      birthdate: "1996-05-15",
      accepted_policies: POLICY_VERSIONS,
    },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = $4, bio = 'Hello there',
         interests = ARRAY['Music', 'Hiking'], photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor, city]
  );
  return { id: user.id, email, password, token, name };
}

async function openSocket(token) {
  const socket = connect(base, { auth: { token }, reconnection: false, transports: ["websocket"] });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

// ---- 1. Unauthorized access tests ---------------------------------------------------------------

test("unauthenticated callers are rejected from all account lifecycle and privacy endpoints", async () => {
  const endpoints = [
    ["GET", "/api/account/status"],
    ["GET", "/api/account/verification"],
    ["GET", "/api/account/privacy"],
    ["PATCH", "/api/account/privacy", { show_city: false }],
    ["GET", "/api/account/consents"],
    ["POST", "/api/account/consents", POLICY_VERSIONS],
    ["POST", "/api/account/deactivate"],
    ["POST", "/api/account/reactivate"],
    ["POST", "/api/account/delete-request", { password: "x" }],
    ["POST", "/api/account/delete-cancel"],
    ["GET", "/api/account/export"],
  ];
  for (const [method, path, body] of endpoints) {
    const res = await api(method, path, { body });
    assert.equal(res.status, 401, `${method} ${path} must reject anonymous caller`);
  }
});

// ---- 2. Cross-account data disclosure & privacy enforcement tests -------------------------------

test("other members' profiles never disclose full birthdate, email, location, or private settings across all endpoints", async () => {
  const alice = await createEligibleMember("Alice Privacy", { gender: "female", city: "Kandy" });
  const bob = await createEligibleMember("Bob Privacy", { gender: "male", city: "Colombo" });

  // Plant raw coordinates directly to prove the whitelist drops them even if present in DB
  await db.query("UPDATE profiles SET lat = 6.9271, lng = 79.8612 WHERE id = $1", [bob.id]);

  const forbidden = ["birthdate", "email", "password", "token_version", "lat", "lng", "privacy_settings", "status", "is_demo", "email_verified_at"];
  const assertNoLeaks = (profile, label) => {
    assert.ok(profile, `${label}: profile missing`);
    assert.equal(typeof profile.age, "number", `${label}: computed age must be present`);
    for (const field of forbidden) {
      assert.equal(field in profile, false, `${label}: forbidden field "${field}" leaked`);
    }
  };

  // Discovery
  const disc = await api("GET", "/api/profiles/discovery", { token: alice.token });
  assert.equal(disc.status, 200);
  const bobInDisc = disc.data.find((p) => p.id === bob.id);
  assertNoLeaks(bobInDisc, "discovery");

  // Bob likes Alice -> Likes You
  assert.equal((await api("POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } })).status, 200);
  const likes = await api("GET", "/api/profiles/likes-you", { token: alice.token });
  assert.equal(likes.status, 200);
  assertNoLeaks(likes.data.find((p) => p.id === bob.id), "likes-you");

  // Alice likes Bob -> Mutual Match (POST /api/swipes)
  const matchRes = await api("POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } });
  assert.equal(matchRes.status, 200);
  assertNoLeaks(matchRes.data.activeMatch.profile, "swipe activeMatch");

  // Conversations list (GET /api/matches) & Quick match (POST /api/matches/quick)
  const convs = await api("GET", "/api/matches", { token: alice.token });
  assert.equal(convs.status, 200);
  assertNoLeaks(convs.data[0].other_user, "matches list");

  const quick = await api("POST", "/api/matches/quick", { token: alice.token, body: { profile_id: bob.id } });
  assert.equal(quick.status, 200);
  assertNoLeaks(quick.data.other_user, "quick match");

  // Privacy settings enforcement: show_city=false, show_online_status=false, discoverable=false, read_receipts=false
  const priv = await api("PATCH", "/api/account/privacy", {
    token: bob.token,
    body: { show_city: false, show_online_status: false, discoverable: false, read_receipts: false },
  });
  assert.equal(priv.status, 200);

  const carol = await createEligibleMember("Carol Viewer", { gender: "female" });
  const carolDisc = await api("GET", "/api/profiles/discovery", { token: carol.token });
  assert.equal(carolDisc.data.some((p) => p.id === bob.id), false, "discoverable=false hides member from discovery");

  const convsAfter = await api("GET", "/api/matches", { token: alice.token });
  assert.equal(convsAfter.data[0].other_user.city, null, "show_city=false hides city in conversations");
  assert.equal(convsAfter.data[0].other_user.is_online, false, "show_online_status=false masks online presence");
});

// ---- 3. Socket revocation tests -----------------------------------------------------------------

test("logout-all, password change, deactivation, and deletion request immediately disconnect active sockets", async () => {
  // logout-all
  const u1 = await createEligibleMember("Socket LogoutAll");
  const s1 = await openSocket(u1.token);
  const closed1 = new Promise((r) => s1.once("disconnect", r));
  assert.equal((await api("POST", "/api/auth/logout-all", { token: u1.token })).status, 200);
  assert.equal(await closed1, "io server disconnect");
  assert.equal((await io.in(userRoom(u1.id)).fetchSockets()).length, 0);

  // change-password
  const u2 = await createEligibleMember("Socket ChangePass");
  const s2 = await openSocket(u2.token);
  const closed2 = new Promise((r) => s2.once("disconnect", r));
  const cp = await api("POST", "/api/auth/change-password", {
    token: u2.token,
    body: { current_password: u2.password, new_password: "Newer#Password456" },
  });
  assert.equal(cp.status, 200);
  assert.equal(await closed2, "io server disconnect");
  assert.equal((await api("GET", "/api/auth/me", { token: u2.token })).status, 401, "old token revoked");
  assert.equal((await api("GET", "/api/auth/me", { token: cp.data.token })).status, 200, "new token works");

  // deactivate
  const u3 = await createEligibleMember("Socket Deactivate");
  const s3 = await openSocket(u3.token);
  const closed3 = new Promise((r) => s3.once("disconnect", r));
  assert.equal((await api("POST", "/api/account/deactivate", { token: u3.token })).status, 200);
  assert.equal(await closed3, "io server disconnect");
  assert.equal((await api("GET", "/api/auth/me", { token: u3.token })).status, 401);
});

// ---- 4. Account lifecycle: deactivation, deletion, purge, export & policy consents --------------

test("account deactivation, deletion request, cancellation, and final purge lifecycle work end-to-end", async () => {
  const member = await createEligibleMember("Lifecycle User");
  const viewer = await createEligibleMember("Lifecycle Viewer");

  // Upload a profile image owned by member so we verify hard-deletion on purge
  const img = await api("POST", "/api/images", { token: member.token, body: { data: PNG_BASE64 } });
  assert.equal(img.status, 201);
  assert.equal((await api("GET", img.data.url)).status, 200);

  // Deactivate -> hidden from viewer -> sign back in -> ineligible until reactivated
  assert.equal((await api("POST", "/api/account/deactivate", { token: member.token })).status, 200);
  const discWhilePaused = await api("GET", "/api/profiles/discovery", { token: viewer.token });
  assert.equal(discWhilePaused.data.some((p) => p.id === member.id), false, "deactivated member is hidden");

  const reLogin = await api("POST", "/api/auth/login", { body: { email: member.email, password: member.password } });
  assert.equal(reLogin.status, 200);
  assert.equal(reLogin.data.user.deactivated, true);
  assert.ok(reLogin.data.user.eligibility.reasons.includes("account_deactivated"));
  assert.equal((await api("GET", "/api/profiles/discovery", { token: reLogin.data.token })).status, 403);

  assert.equal((await api("POST", "/api/account/reactivate", { token: reLogin.data.token })).status, 200);
  assert.equal((await api("GET", "/api/profiles/discovery", { token: reLogin.data.token })).status, 200);

  // Data export returns only own data, no secrets, and respects export rate limit (EXPORT_RATE_LIMIT=2)
  const exp1 = await api("GET", "/api/account/export", { token: reLogin.data.token });
  assert.equal(exp1.status, 200);
  assert.equal(exp1.data.profile.id, member.id);
  assert.equal("password" in exp1.data.profile, false);
  assert.equal("token_version" in exp1.data.profile, false);
  assert.equal(exp1.data.profile.verification.verified_badge_eligible, false);
  assert.equal((await api("GET", "/api/account/export", { token: reLogin.data.token })).status, 200);
  const expLimited = await api("GET", "/api/account/export", { token: reLogin.data.token });
  assert.equal(expLimited.status, 429, "export endpoint enforces rate limit");

  // Wrong password cannot schedule deletion
  const badDel = await api("POST", "/api/account/delete-request", {
    token: reLogin.data.token,
    body: { password: "Wrong#Password999" },
  });
  assert.equal(badDel.status, 403);

  // Schedule deletion -> revokes token -> sign back in -> cancel -> re-schedule -> finalize purge
  const s = await openSocket(reLogin.data.token);
  const closed = new Promise((r) => s.once("disconnect", r));
  const delReq = await api("POST", "/api/account/delete-request", {
    token: reLogin.data.token,
    body: { password: member.password, reason: "Leaving app" },
  });
  assert.equal(delReq.status, 200);
  assert.equal(delReq.data.status, "pending_deletion");
  assert.equal(await closed, "io server disconnect");

  const reLogin2 = await api("POST", "/api/auth/login", { body: { email: member.email, password: member.password } });
  assert.equal(reLogin2.status, 200);
  assert.ok(reLogin2.data.user.eligibility.reasons.includes("account_closing"));
  assert.equal((await api("POST", "/api/account/delete-cancel", { token: reLogin2.data.token })).status, 200);

  // Re-request deletion and simulate elapsed grace window -> purgeExpiredDeletions
  assert.equal((await api("POST", "/api/account/delete-request", {
    token: reLogin2.data.token,
    body: { password: member.password },
  })).status, 200);
  await db.query("UPDATE profiles SET deletion_scheduled_for = NOW() - INTERVAL '1 minute' WHERE id = $1", [member.id]);
  const purged = await purgeExpiredDeletions(io);
  assert.ok(purged >= 1);

  // Verify PII scrubbed, owned image deleted, login refused with account_closed
  const afterRow = (await db.query("SELECT status, name, email, birthdate, photos FROM profiles WHERE id = $1", [member.id])).rows[0];
  assert.equal(afterRow.status, "deleted");
  assert.equal(afterRow.name, "Deleted account");
  assert.match(afterRow.email, /@deleted\.dateza\.invalid$/);
  assert.equal(afterRow.birthdate, null);
  assert.equal((await api("GET", img.data.url)).status, 404, "owned uploaded image deleted on account purge");
});

test("policy consent re-acceptance blocks dating until current policy versions are accepted", async () => {
  const member = await createEligibleMember("Policy Member");
  // Simulate an older accepted version
  await db.query("UPDATE privacy_consents SET version = 'draft-0' WHERE user_id = $1", [member.id]);

  const blocked = await api("GET", "/api/profiles/discovery", { token: member.token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.reason, "policy_reacceptance_required");

  const status = await api("GET", "/api/account/consents", { token: member.token });
  assert.equal(status.status, 200);
  assert.equal(status.data.needs_reacceptance, true);

  // Re-accept current versions -> eligible again
  const accepted = await api("POST", "/api/account/consents", { token: member.token, body: POLICY_VERSIONS });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.needs_reacceptance, false);
  assert.equal((await api("GET", "/api/profiles/discovery", { token: member.token })).status, 200);
});

// ---- 5. Encryption downgrade & backup concurrency tests -----------------------------------------

test("encryption backup optimistic concurrency rejects stale updates and plaintext downgrade is refused", async () => {
  const alice = await createEligibleMember("E2EE Alice");
  const bob = await createEligibleMember("E2EE Bob");

  // Save initial key + backup for Alice
  assert.equal((await api("PUT", "/api/keys/me", {
    token: alice.token,
    body: { public_key: VALID_PUBKEY_A, backup: "initialBackupBlob123" },
  })).status, 204);

  const keys = await api("GET", "/api/keys/me", { token: alice.token });
  assert.equal(keys.status, 200);
  const currentHash = keys.headers.get("x-backup-hash");
  assert.match(currentHash, /^[0-9a-f]{64}$/);

  // Stale previous_backup_hash is rejected with 409 key_conflict
  const stale = await api("PUT", "/api/keys/me", {
    token: alice.token,
    body: { public_key: VALID_PUBKEY_A, backup: "clobberedBlob", previous_backup_hash: "0".repeat(64) },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "key_conflict");

  // Matching previous_backup_hash succeeds
  const validUpdate = await api("PUT", "/api/keys/me", {
    token: alice.token,
    body: { public_key: VALID_PUBKEY_A, backup: "updatedBackupBlob456", previous_backup_hash: currentHash },
  });
  assert.equal(validUpdate.status, 204);

  // Match Alice & Bob, then verify plaintext message is refused with 400 encryption_required
  assert.equal((await api("POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } })).status, 200);
  const matched = await api("POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
  const matchId = matched.data.activeMatch.match.id;

  const downgrade = await api("POST", `/api/matches/${matchId}/messages`, {
    token: bob.token,
    body: { body: "attempting plaintext downgrade", encrypted: false, client_id: crypto.randomUUID() },
  });
  assert.equal(downgrade.status, 400);
  assert.equal(downgrade.data.code, "encryption_required");

  // Save Bob's key too and verify malformed ciphertext is refused
  assert.equal((await api("PUT", "/api/keys/me", {
    token: bob.token,
    body: { public_key: VALID_PUBKEY_B, backup: "bobBackupBlob123" },
  })).status, 204);
  const bogus = await api("POST", `/api/matches/${matchId}/messages`, {
    token: bob.token,
    body: { body: "not-a-valid-envelope", encrypted: true, client_id: crypto.randomUUID() },
  });
  assert.equal(bogus.status, 400);
});

// ---- 6. Demo isolation & global capacity cap regression tests -----------------------------------

test("demo accounts cannot mutate profiles via onboarding or account routes, and active room cap is enforced", async () => {
  await db.query("DELETE FROM demo_rooms");

  const r1 = await api("POST", "/api/auth/demo", { body: { persona: "alex" } });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const demoToken = r1.data.token;

  // Onboarding write & lifecycle write blocked for demo
  assert.equal((await api("PATCH", "/api/onboarding/basics", { token: demoToken, body: { name: "Hacked Demo" } })).status, 403);
  assert.equal((await api("POST", "/api/onboarding/complete", { token: demoToken })).status, 403);
  assert.equal((await api("PATCH", "/api/account/privacy", { token: demoToken, body: { discoverable: false } })).status, 403);
  assert.equal((await api("GET", "/api/account/export", { token: demoToken })).status, 403);

  // Room 2 fits within DEMO_MAX_ACTIVE_ROOMS=2; Room 3 returns 503 demo_capacity_reached
  const r2 = await api("POST", "/api/auth/demo", { body: { persona: "ivy" } });
  assert.equal(r2.status, 200);
  const r3 = await api("POST", "/api/auth/demo", { body: { persona: "elena" } });
  assert.equal(r3.status, 503);
  assert.equal(r3.data.code, "demo_capacity_reached");

  await db.query("DELETE FROM demo_rooms");
});
