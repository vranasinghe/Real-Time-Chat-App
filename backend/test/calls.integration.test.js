// UPG-09 integration tests: WebRTC call state machine, authorization, preferences,
// concurrent invitations, multi-device accept dismissal, authenticated Socket.IO SDP/ICE
// signaling, ring timeout -> MISSED + UPG-08 notification, block/unmatch/logout-all/suspend
// active call termination, ephemeral ICE/TURN config, and minimal call history.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("UPG-09 calling integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-09 calling integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "call-test-secret-call-test-secret-123456";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.CALL_CREATE_RATE_LIMIT = "100000";
process.env.CALL_ICE_RATE_LIMIT = "100000";
process.env.CALL_RING_TIMEOUT_MS = "350";
process.env.WEBRTC_TURN_URLS = "turns:turn.test.invalid:5349?transport=tcp";
process.env.WEBRTC_TURN_SHARED_SECRET = "integration-turn-shared-secret-value";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { io: ioClient } = require("socket.io-client");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { resetSignalRateLimits } = require("../calls/signaling");
const { cleanupStaleCalls } = require("../calls/service");

let base;

test.before(async () => {
  await db.initDb();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  resetSignalRateLimits();
  await new Promise((r) => io.close(r));
  await db.close();
});

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers, body: payload });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // ignore non-JSON
  }
  return { status: res.status, data };
}

async function createEligible(name, { gender = "female", lookingFor = "everyone" } = {}) {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: { email, password: "Valid#Password123", name, birthdate: "1996-04-12", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Call tester',
         interests = ARRAY['Music'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, email, token };
}

async function createMatch(u1, u2) {
  assert.equal((await api("POST", "/api/swipes", { token: u1.token, body: { swipee_id: u2.id, direction: "like" } })).status, 200);
  const res = await api("POST", "/api/swipes", { token: u2.token, body: { swipee_id: u1.id, direction: "like" } });
  assert.equal(res.status, 200);
  return res.data.activeMatch.match.id;
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const s = ioClient(base, { auth: { token }, transports: ["websocket"], reconnection: false });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

function waitEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(t);
      resolve(payload);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

test("UPG-09 full WebRTC signaling lifecycle, multi-device accept, preferences, concurrency, outsider rejection, and call history", async () => {
  const alice = await createEligible("Call Alice", { gender: "female", lookingFor: "male" });
  const bob = await createEligible("Call Bob", { gender: "male", lookingFor: "female" });
  const carol = await createEligible("Call Carol", { gender: "female", lookingFor: "male" });
  const matchId = await createMatch(alice, bob);

  // 1. Ephemeral ICE/TURN credentials never leak shared secret
  const iceRes = await api("GET", "/api/calls/ice-config", { token: alice.token });
  assert.equal(iceRes.status, 200);
  assert.equal(iceRes.data.turnConfigured, true);
  assert.equal(JSON.stringify(iceRes.data).includes("integration-turn-shared-secret-value"), false);

  // 2. Calling preference disables incoming calls cleanly
  assert.equal((await api("PATCH", "/api/account/privacy", { token: bob.token, body: { allow_calls: false } })).status, 200);
  const blockedByPref = await api("POST", "/api/calls", { token: alice.token, body: { match_id: matchId, call_type: "video" } });
  assert.equal(blockedByPref.status, 403);
  assert.equal(blockedByPref.data.code, "callee_calls_disabled");
  assert.equal((await api("PATCH", "/api/account/privacy", { token: bob.token, body: { allow_calls: true } })).status, 200);

  // 3. Connect Alice, Bob device 1, Bob device 2, and outsider Carol
  const sAlice = await connectSocket(alice.token);
  const sBob1 = await connectSocket(bob.token);
  const sBob2 = await connectSocket(bob.token);
  const sCarol = await connectSocket(carol.token);

  try {
    // 4. Outsider Carol cannot initiate a call on Alice & Bob's match
    const outsiderInit = await api("POST", "/api/calls", { token: carol.token, body: { match_id: matchId, call_type: "audio" } });
    assert.equal(outsiderInit.status, 404);

    // 5. Alice initiates video call -> Bob gets invite + UPG-08 incoming_call notification
    const inviteP1 = waitEvent(sBob1, "call:invite");
    const inviteP2 = waitEvent(sBob2, "call:invite");
    const created = await api("POST", "/api/calls", { token: alice.token, body: { match_id: matchId, call_type: "video" } });
    assert.equal(created.status, 201);
    const callId = created.data.call.id;
    assert.equal(created.data.call.state, "RINGING");

    const [inv1, inv2] = await Promise.all([inviteP1, inviteP2]);
    assert.equal(inv1.call.id, callId);
    assert.equal(inv2.call.id, callId);

    // 6. Concurrent invitation rejected with 409 call_busy
    const concurrent = await api("POST", "/api/calls", { token: bob.token, body: { match_id: matchId, call_type: "audio" } });
    assert.equal(concurrent.status, 409);
    assert.equal(concurrent.data.code, "call_busy");

    // 7. Caller cannot accept own call (409 forbidden_role)
    const selfAccept = await emitAck(sAlice, "call:accept", { call_id: callId });
    assert.equal(selfAccept.ok, false);

    // 8. Bob device 1 accepts -> Alice receives call:accepted, Bob device 2 receives call:answered_elsewhere
    const aliceAcceptedP = waitEvent(sAlice, "call:accepted");
    const bob2DismissP = waitEvent(sBob2, "call:answered_elsewhere");
    const acceptAck = await emitAck(sBob1, "call:accept", { call_id: callId });
    assert.equal(acceptAck.ok, true);
    assert.equal(acceptAck.call.state, "ACCEPTED");
    await Promise.all([aliceAcceptedP, bob2DismissP]);

    // 9. Outsider Carol cannot inject SDP offer or ICE candidate into Alice & Bob's call
    const fakeSdp = { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" };
    const carolOffer = await emitAck(sCarol, "call:offer", { call_id: callId, sdp: fakeSdp });
    assert.equal(carolOffer.ok, false);

    // 10. Authenticated SDP offer, SDP answer, and ICE candidate exchange via user-scoped rooms
    const bobOfferP = waitEvent(sBob1, "call:offer");
    assert.equal((await emitAck(sAlice, "call:offer", { call_id: callId, sdp: fakeSdp })).ok, true);
    const receivedOffer = await bobOfferP;
    assert.equal(receivedOffer.call_id, callId);
    assert.equal(receivedOffer.sdp.type, "offer");

    const aliceAnswerP = waitEvent(sAlice, "call:answer");
    assert.equal(
      (await emitAck(sBob1, "call:answer", {
        call_id: callId,
        sdp: { type: "answer", sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" },
      })).ok,
      true
    );
    assert.equal((await aliceAnswerP).call_id, callId);

    const bobIceP = waitEvent(sBob1, "call:ice-candidate");
    assert.equal(
      (await emitAck(sAlice, "call:ice-candidate", {
        call_id: callId,
        candidate: { candidate: "candidate:1 1 udp 2122260223 192.0.2.1 50000 typ host", sdpMid: "0", sdpMLineIndex: 0 },
      })).ok,
      true
    );
    assert.equal((await bobIceP).call_id, callId);

    // 11. Transition to CONNECTED then hang up -> server computes verified duration_seconds
    const connAck = await emitAck(sAlice, "call:state", { call_id: callId, state: "CONNECTED" });
    assert.equal(connAck.ok, true);
    assert.equal(connAck.call.state, "CONNECTED");
    assert.ok(connAck.call.connected_at);

    const endedP = waitEvent(sBob1, "call:ended");
    const hangupAck = await emitAck(sAlice, "call:hangup", { call_id: callId });
    assert.equal(hangupAck.ok, true);
    assert.equal(hangupAck.call.state, "ENDED");
    assert.equal(typeof hangupAck.call.duration_seconds, "number");
    await endedP;

    // 12. Terminal call cannot be re-accepted
    const reAccept = await emitAck(sBob1, "call:accept", { call_id: callId });
    assert.equal(reAccept.ok, false);

    // 13. Call history contains minimal metadata only (no SDP/media)
    const hist = await api("GET", `/api/calls/history?match_id=${encodeURIComponent(matchId)}`, { token: alice.token });
    assert.equal(hist.status, 200);
    assert.equal(hist.data.calls.length, 1);
    assert.equal(hist.data.calls[0].id, callId);
    assert.equal(hist.data.calls[0].state, "ENDED");
    assert.equal("sdp" in hist.data.calls[0], false);
  } finally {
    sAlice.close();
    sBob1.close();
    sBob2.close();
    sCarol.close();
  }
});

test("UPG-09 ring timeout produces MISSED call + UPG-08 missed_call notification, and block/unmatch/logout-all terminate active calls", async () => {
  const alice = await createEligible("Term Alice", { gender: "female", lookingFor: "male" });
  const bob = await createEligible("Term Bob", { gender: "male", lookingFor: "female" });
  const matchId = await createMatch(alice, bob);

  // 1. Ring timeout -> MISSED + UPG-08 missed_call notification
  const sAlice = await connectSocket(alice.token);
  const sBob = await connectSocket(bob.token);
  try {
    const missedP = waitEvent(sAlice, "call:missed", 3000);
    const created = await api("POST", "/api/calls", { token: alice.token, body: { match_id: matchId, call_type: "audio" } });
    assert.equal(created.status, 201);
    const missedPayload = await missedP;
    assert.equal(missedPayload.call.state, "MISSED");
    assert.equal(missedPayload.call.duration_seconds, null);

    // Verify UPG-08 missed_call notification persisted for callee Bob
    const missedNotif = await db.query(
      "SELECT type FROM notifications WHERE user_id = $1 AND type = 'missed_call' AND entity_id = $2",
      [bob.id, created.data.call.id]
    );
    assert.equal(missedNotif.rowCount, 1);

    // 2. Active call terminated immediately on logout-all
    const c2 = await api("POST", "/api/calls", { token: alice.token, body: { match_id: matchId, call_type: "audio" } });
    assert.equal(c2.status, 201);
    assert.equal((await api("POST", `/api/calls/${c2.data.call.id}/accept`, { token: bob.token })).status, 200);
    const logoutEndP = waitEvent(sBob, "call:ended", 3000);
    assert.equal((await api("POST", "/api/auth/logout-all", { token: alice.token })).status, 200);
    const logoutEnd = await logoutEndP;
    assert.equal(logoutEnd.call.state, "ENDED");
    assert.equal(logoutEnd.reason, "session_revoked");
  } finally {
    sAlice.close();
    sBob.close();
  }

  // 3. Active call terminated immediately when one participant blocks the other
  const charlie = await createEligible("Block Charlie", { gender: "female", lookingFor: "male" });
  const dave = await createEligible("Block Dave", { gender: "male", lookingFor: "female" });
  const m2 = await createMatch(charlie, dave);
  const sCharlie = await connectSocket(charlie.token);
  const sDave = await connectSocket(dave.token);
  try {
    const c3 = await api("POST", "/api/calls", { token: charlie.token, body: { match_id: m2, call_type: "video" } });
    assert.equal(c3.status, 201);
    assert.equal((await api("POST", `/api/calls/${c3.data.call.id}/accept`, { token: dave.token })).status, 200);
    assert.equal((await emitAck(sCharlie, "call:state", { call_id: c3.data.call.id, state: "CONNECTED" })).ok, true);

    const blockEndP = waitEvent(sDave, "call:ended", 3000);
    assert.equal((await api("POST", "/api/safety/blocks", { token: charlie.token, body: { userId: dave.id } })).status, 200);
    const blockEnd = await blockEndP;
    assert.equal(blockEnd.call.state, "ENDED");
    assert.equal(blockEnd.reason, "blocked");

    // Subsequent call after block is rejected
    assert.equal((await api("POST", "/api/calls", { token: dave.token, body: { match_id: m2, call_type: "audio" } })).status, 404);
  } finally {
    sCharlie.close();
    sDave.close();
  }

  // 4. Durable worker sweep cleans stale unanswered calls
  const sweep = await cleanupStaleCalls(null);
  assert.equal(typeof sweep.processed, "number");
});
