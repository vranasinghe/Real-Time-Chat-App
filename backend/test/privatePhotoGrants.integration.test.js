// Real-PostgreSQL integration tests for per-photo sharing, view-once atomicity,
// expiring grants, single-photo revocation, safety reporting, and block isolation.

const { isLocalDatabase } = require("../dbSafety");
const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB || !isLocalDatabase(TEST_DB)) {
  console.error("Set TEST_DATABASE_URL to a local throwaway PostgreSQL database.");
  process.exit(1);
}

process.env.DATABASE_URL = TEST_DB;
process.env.JWT_SECRET = process.env.JWT_SECRET || "grants-integration-secret-at-least-32-chars-1234";
process.env.NODE_ENV = "test";
process.env.REQUIRE_EMAIL_VERIFICATION = "false";
process.env.CORS_ORIGIN = "";
process.env.AUTH_RATE_LIMIT = "10000";
process.env.REGISTER_RATE_LIMIT = "10000";
process.env.API_RATE_LIMIT = "10000";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const db = require("../db");
const { server, io } = require("../index");
const { POLICY_VERSIONS } = require("../policies");
const { purgeExpiredGrants, parseGrantOptions } = require("../privatePhotos");

// Valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

let baseUrl;

async function api(path, { method = "GET", token, body, rawBody } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (rawBody) headers["Content-Type"] = "application/octet-stream";
  else if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: rawBody || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json")
    ? await res.json().catch(() => null)
    : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

async function createEligibleMember(name) {
  const email = `${name.toLowerCase()}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: { email, password: "Str0ng#Password!", name, birthdate: "1996-05-10", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, `register ${name} failed: ${JSON.stringify(reg.data)}`);
  const token = reg.data.token;
  const id = reg.data.user.id;
  await db.query(
    `UPDATE profiles
     SET email_verified_at = now(), profile_completed_at = now(), gender = 'Woman', looking_for = 'Everyone',
         bio = 'Testing private photo grants', photos = ARRAY['https://example.com/p.jpg']
     WHERE id = $1`,
    [id]
  );
  return { id, token, email };
}

test.before(async () => {
  await db.initDb();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  io.close();
  await new Promise((r) => server.close(r));
  await db.pool.end();
});

test("parseGrantOptions validates allowed expiry durations cleanly", () => {
  assert.equal(parseGrantOptions({}).error, null);
  assert.equal(parseGrantOptions({ view_once: true, expires_in_hours: 1 }).viewOnce, true);
  assert.ok(parseGrantOptions({ expires_in_hours: 24 }).expiresAt);
  assert.ok(parseGrantOptions({ expires_in_hours: 168 }).expiresAt);
  assert.ok(parseGrantOptions({ expires_in_hours: 999 }).error);
  assert.ok(parseGrantOptions({ expires_in_hours: -5 }).error);
});

test("per-photo sharing isolates selected photo, enforces atomic view-once, expiry, single revoke, and block cutoff", async () => {
  const alice = await createEligibleMember("Alice");
  const bob = await createEligibleMember("Bob");
  const charlie = await createEligibleMember("Charlie");

  // Mutual match between Alice and Bob
  const s1 = await api("/api/swipes", { method: "POST", token: alice.token, body: { swipee_id: bob.id, direction: "like" } });
  assert.equal(s1.status, 200);
  const s2 = await api("/api/swipes", { method: "POST", token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
  assert.equal(s2.status, 200);
  const matchId = s2.data.activeMatch?.match?.id || s2.data.match_id || s2.data.match?.id;
  assert.ok(matchId, `expected match_id from swipe: ${JSON.stringify(s2.data)}`);

  // Alice uploads 3 private photos
  const p1 = await api("/api/private-photos", { method: "POST", token: alice.token, rawBody: TINY_PNG });
  const p2 = await api("/api/private-photos", { method: "POST", token: alice.token, rawBody: TINY_PNG });
  const p3 = await api("/api/private-photos", { method: "POST", token: alice.token, rawBody: TINY_PNG });
  assert.equal(p1.status, 201);
  assert.equal(p2.status, 201);
  assert.equal(p3.status, 201);
  const id1 = p1.data.id;
  const id2 = p2.data.id;
  const id3 = p3.data.id;

  // Before sharing: Bob and Charlie cannot read any of Alice's private photos
  assert.equal((await api(`/api/private-photos/${id1}`, { token: bob.token })).status, 404);
  assert.equal((await api(`/api/private-photos/${id1}`, { token: charlie.token })).status, 404);

  // 1) Alice shares ONLY photo 1 (standard + 24h expiry) and photo 2 (view-once) with Bob. Photo 3 remains private!
  const g1 = await api(`/api/private-photos/matches/${matchId}/photos/${id1}/share`, {
    method: "PUT",
    token: alice.token,
    body: { view_once: false, expires_in_hours: 24 },
  });
  assert.equal(g1.status, 200);
  assert.equal(g1.data.grant.view_once, false);
  assert.ok(g1.data.grant.expires_at);

  const g2 = await api(`/api/private-photos/matches/${matchId}/photos/${id2}/share`, {
    method: "PUT",
    token: alice.token,
    body: { view_once: true, expires_in_hours: 1 },
  });
  assert.equal(g2.status, 200);
  assert.equal(g2.data.grant.view_once, true);

  // Bob sees photos 1 and 2 in match album, NEVER photo 3
  const bobView = await api(`/api/private-photos/matches/${matchId}`, { token: bob.token });
  assert.equal(bobView.status, 200);
  assert.equal(bobView.data.partner_sharing, true);
  assert.deepEqual(bobView.data.photos.map((x) => x.id).sort(), [id1, id2].sort());

  // Standard shared photo 1 is readable by Bob, NOT by Charlie; unshared photo 3 stays 404 for Bob
  const read1 = await api(`/api/private-photos/${id1}`, { token: bob.token });
  assert.equal(read1.status, 200);
  assert.equal(read1.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(Buffer.compare(read1.data, TINY_PNG), 0);
  assert.equal((await api(`/api/private-photos/${id1}`, { token: charlie.token })).status, 404);
  assert.equal((await api(`/api/private-photos/${id3}`, { token: bob.token })).status, 404);

  // 2) View-once photo 2 CANNOT be bypassed via direct GET /:id!
  assert.equal((await api(`/api/private-photos/${id2}`, { token: bob.token })).status, 404);

  // Outsider Charlie cannot consume Bob's view-once photo
  assert.equal((await api(`/api/private-photos/matches/${matchId}/photos/${id2}/consume`, { method: "POST", token: charlie.token })).status, 404);

  // Concurrent view-once consumption: strictly ONE succeeds (200), the second fails (404)!
  const [cA, cB] = await Promise.all([
    api(`/api/private-photos/matches/${matchId}/photos/${id2}/consume`, { method: "POST", token: bob.token }),
    api(`/api/private-photos/matches/${matchId}/photos/${id2}/consume`, { method: "POST", token: bob.token }),
  ]);
  const statuses = [cA.status, cB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 404], "exactly one concurrent view-once consume must succeed");
  const winner = cA.status === 200 ? cA : cB;
  assert.equal(Buffer.compare(Buffer.from(winner.data.data_base64, "base64"), TINY_PNG), 0);
  assert.ok(winner.data.viewed_at);

  // Any subsequent consume returns 404; Alice still owns and can read her original photo 2!
  assert.equal((await api(`/api/private-photos/matches/${matchId}/photos/${id2}/consume`, { method: "POST", token: bob.token })).status, 404);
  assert.equal((await api(`/api/private-photos/${id2}`, { token: alice.token })).status, 200);

  // Alice sees photo 2 marked `consumed: true` in her match view
  const aliceView = await api(`/api/private-photos/matches/${matchId}`, { token: alice.token });
  const p2Mine = aliceView.data.my_photos.find((x) => x.id === id2);
  assert.equal(p2Mine.grant.consumed, true);
  assert.equal(p2Mine.grant.active, false);

  // Bob can still report the just-viewed view-once photo within the 10-minute safety window
  const reportRes = await api("/api/safety/reports", {
    method: "POST",
    token: bob.token,
    body: { userId: alice.id, matchId, privatePhotoId: id2, reason: "inappropriate", details: "Testing view-once safety report" },
  });
  assert.equal(reportRes.status, 201);

  // 3) Expiry enforcement: backdate photo 1's grant expiry into the past -> Bob immediately gets 404
  await db.query("UPDATE private_photo_grants SET expires_at = now() - interval '1 minute' WHERE match_id = $1 AND photo_id = $2", [matchId, id1]);
  assert.equal((await api(`/api/private-photos/${id1}`, { token: bob.token })).status, 404);
  const purgedCount = await purgeExpiredGrants();
  assert.ok(purgedCount >= 1);

  // 4) Single-photo revoke & block cutoff: Alice shares photo 1 & photo 3, revokes only photo 1 -> photo 3 still works, then block kills photo 3
  assert.equal((await api(`/api/private-photos/matches/${matchId}/photos/${id1}/share`, { method: "PUT", token: alice.token, body: { view_once: false } })).status, 200);
  assert.equal((await api(`/api/private-photos/matches/${matchId}/photos/${id3}/share`, { method: "PUT", token: alice.token, body: { view_once: false } })).status, 200);
  assert.equal((await api(`/api/private-photos/matches/${matchId}/photos/${id1}/share`, { method: "DELETE", token: alice.token })).status, 200);

  assert.equal((await api(`/api/private-photos/${id1}`, { token: bob.token })).status, 404);
  assert.equal((await api(`/api/private-photos/${id3}`, { token: bob.token })).status, 200);

  // Blocking immediately cuts off photo 3
  const blk = await api("/api/safety/blocks", { method: "POST", token: alice.token, body: { userId: bob.id } });
  assert.equal(blk.status, 200);
  assert.equal((await api(`/api/private-photos/${id3}`, { token: bob.token })).status, 404);
});
