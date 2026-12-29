// UPG-04 integration tests: replies, reactions, versioned encrypted edits, deletion tombstones,
// pins, ephemeral typing indicators, simultaneous senders, duplicate retries, multi-device sync,
// socket reconnection, unauthorized access, blocking mid-conversation, missing reply target,
// deleted/expired media, and encrypted + legacy compatibility.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("advanced messaging integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-04 integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "msg-test-secret-msg-test-secret-123456";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.TYPING_THROTTLE_MS = "150";
process.env.TYPING_TTL_MS = "600";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { io: connect } = require("socket.io-client");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { messageContext, messageEditContext, openWithMessageKey } = require("../messageEnvelope");
const { sealForTest, newPublicKey } = require("./sealForTest");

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
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: { email, password: "Valid#Password123", name, birthdate: "1996-05-15", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Chat tester',
         interests = ARRAY['Music'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, token, name };
}

async function matchPair(a, b) {
  assert.equal((await api("POST", "/api/swipes", { token: a.token, body: { swipee_id: b.id, direction: "like" } })).status, 200);
  const res = await api("POST", "/api/swipes", { token: b.token, body: { swipee_id: a.id, direction: "like" } });
  assert.equal(res.status, 200);
  return res.data.activeMatch.match.id;
}

async function openSocket(token) {
  const s = connect(base, { auth: { token }, reconnection: false, transports: ["websocket"] });
  await new Promise((resolve, reject) => {
    s.once("connect", resolve);
    s.once("connect_error", reject);
  });
  return s;
}

function waitForEvent(socket, event, predicate = () => true, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    function onEvent(payload) {
      if (predicate(payload)) {
        clearTimeout(timer);
        socket.off(event, onEvent);
        resolve(payload);
      }
    }
    socket.on(event, onEvent);
  });
}

test("simultaneous senders, replies, reactions, edits, tombstones, pins, multi-device sync, reconnect, and legacy compatibility", async () => {
  const alice = await createEligible("Msg Alice", "female", "male");
  const bob = await createEligible("Msg Bob", "male", "female");
  const carol = await createEligible("Msg Carol Outsider", "female", "male");
  const matchId = await matchPair(alice, bob);

  // Multi-device: Alice opens TWO simultaneous sockets; Bob opens one
  const aliceDev1 = await openSocket(alice.token);
  const aliceDev2 = await openSocket(alice.token);
  const bobSock = await openSocket(bob.token);

  try {
    // 1. Two simultaneous senders (legacy plaintext mode before keys registered)
    const cidA = crypto.randomUUID();
    const cidB = crypto.randomUUID();
    const [resA, resB] = await Promise.all([
      api("POST", `/api/matches/${matchId}/messages`, { token: alice.token, body: { body: "Hi Bob!", client_id: cidA } }),
      api("POST", `/api/matches/${matchId}/messages`, { token: bob.token, body: { body: "Hi Alice!", client_id: cidB } }),
    ]);
    assert.equal(resA.status, 201);
    assert.equal(resB.status, 201);

    // 2. Duplicate retry returns original message (200) without creating a duplicate
    const retryA = await api("POST", `/api/matches/${matchId}/messages`, { token: alice.token, body: { body: "Hi Bob!", client_id: cidA } });
    assert.equal(retryA.status, 200);
    assert.equal(retryA.data.id, resA.data.id);

    // 3. Replies: valid in-thread reply works; missing/other-match target rejected
    const badReply = await api("POST", `/api/matches/${matchId}/messages`, {
      token: bob.token,
      body: { body: "Ghost reply", reply_to_message_id: 999999 },
    });
    assert.equal(badReply.status, 400);
    assert.equal(badReply.data.code, "invalid_reply_target");

    const replyEv1 = waitForEvent(aliceDev1, "new_message", (m) => m.reply_to_message_id === resA.data.id);
    const replyEv2 = waitForEvent(aliceDev2, "new_message", (m) => m.reply_to_message_id === resA.data.id);
    const replyRes = await api("POST", `/api/matches/${matchId}/messages`, {
      token: bob.token,
      body: { body: "Replying to you!", reply_to_message_id: resA.data.id, client_id: crypto.randomUUID() },
    });
    assert.equal(replyRes.status, 201);
    assert.equal(replyRes.data.reply_to_message_id, resA.data.id);
    // Multi-device verification: BOTH Alice sockets received the reply
    const [r1, r2] = await Promise.all([replyEv1, replyEv2]);
    assert.equal(r1.id, replyRes.data.id);
    assert.equal(r2.id, replyRes.data.id);

    // 4. Reactions: add, change, retry-safe duplicate, remove + multi-device sync
    const rxWait1 = waitForEvent(aliceDev1, "message_reaction", (e) => e.emoji === "❤️");
    const rxWait2 = waitForEvent(aliceDev2, "message_reaction", (e) => e.emoji === "❤️");
    const rxAdd = await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, {
      token: bob.token,
      body: { emoji: "❤️" },
    });
    assert.equal(rxAdd.status, 200);
    await Promise.all([rxWait1, rxWait2]);

    // Invalid emoji rejected
    assert.equal(
      (await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token, body: { emoji: "INVALID" } })).status,
      400
    );
    // Change reaction + retry same reaction idempotently
    assert.equal((await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token, body: { emoji: "🔥" } })).status, 200);
    assert.equal((await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token, body: { emoji: "🔥" } })).status, 200);
    const rxDel = await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token });
    assert.equal(rxDel.status, 200);
    assert.equal(rxDel.data.action, "removed");
    // Repeat remove is idempotent
    assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token })).status, 200);

    // 5. Pin & Unpin (only 1 active pin per thread)
    const pin1 = await api("POST", `/api/matches/${matchId}/messages/${resA.data.id}/pin`, { token: bob.token });
    assert.equal(pin1.status, 200);
    assert.ok(pin1.data.pinned_at);
    const pin2 = await api("POST", `/api/matches/${matchId}/messages/${resB.data.id}/pin`, { token: alice.token });
    assert.equal(pin2.status, 200);
    const pagePinned = await api("GET", `/api/matches/${matchId}/messages`, { token: alice.token });
    assert.equal(pagePinned.data.filter((m) => m.pinned_at).length, 1, "only one message pinned at a time");
    assert.equal(pagePinned.data.find((m) => m.pinned_at).id, resB.data.id);
    assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${resB.data.id}/pin`, { token: alice.token })).status, 200);

    // 6. Unauthorized outsider Carol & non-sender edit/delete checks
    assert.equal((await api("PATCH", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: carol.token, body: { body: "hack" } })).status, 403);
    assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: carol.token })).status, 403);
    assert.equal((await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: carol.token, body: { emoji: "❤️" } })).status, 403);
    assert.equal((await api("POST", `/api/matches/${matchId}/messages/${resA.data.id}/pin`, { token: carol.token })).status, 403);
    assert.equal((await api("PATCH", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: bob.token, body: { body: "not mine" } })).status, 403);
    assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: bob.token })).status, 403);

    // 7. Socket disconnect + reconnect recovery while Alice edits and deletes a message
    bobSock.disconnect();
    const editRes = await api("PATCH", `/api/matches/${matchId}/messages/${resA.data.id}`, {
      token: alice.token,
      body: { body: "Hi Bob (edited)!", expected_version: 0 },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.edit_version, 1);

    // Stale expected_version returns 409 version_conflict
    const staleEdit = await api("PATCH", `/api/matches/${matchId}/messages/${resA.data.id}`, {
      token: alice.token,
      body: { body: "Stale overwrite", expected_version: 0 },
    });
    assert.equal(staleEdit.status, 409);
    assert.equal(staleEdit.data.code, "version_conflict");

    // Delete resA (tombstone); verify idempotent repeat & refusal to edit/react/pin deleted message
    const delRes = await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: alice.token });
    assert.equal(delRes.status, 200);
    assert.ok(delRes.data.deleted_at);
    assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: alice.token })).status, 200);
    assert.equal((await api("PATCH", `/api/matches/${matchId}/messages/${resA.data.id}`, { token: alice.token, body: { body: "resurrect" } })).status, 410);
    assert.equal((await api("PUT", `/api/matches/${matchId}/messages/${resA.data.id}/reaction`, { token: bob.token, body: { emoji: "❤️" } })).status, 410);
    assert.equal((await api("POST", `/api/matches/${matchId}/messages/${resA.data.id}/pin`, { token: bob.token })).status, 410);

    // Bob reconnects and fetches thread: sees tombstone on resA and intact reply referencing resA
    const bobReconnected = await openSocket(bob.token);
    try {
      const synced = await api("GET", `/api/matches/${matchId}/messages`, { token: bob.token });
      assert.equal(synced.status, 200);
      const tombstone = synced.data.find((m) => m.id === resA.data.id);
      assert.ok(tombstone.deleted_at && tombstone.body === "");
      const childReply = synced.data.find((m) => m.id === replyRes.data.id);
      assert.equal(childReply.reply_to_message_id, resA.data.id, "reply remains intact after parent deletion");
    } finally {
      bobReconnected.disconnect();
    }
  } finally {
    aliceDev1.disconnect();
    aliceDev2.disconnect();
    bobSock.disconnect();
  }
});

test("encrypted versioned edits, typing authorization/expiry, deleted/expired media, and blocking during delivery", async () => {
  const alice = await createEligible("E2E Alice", "female", "male");
  const bob = await createEligible("E2E Bob", "male", "female");
  const carol = await createEligible("E2E Carol", "female", "male");
  const matchId = await matchPair(alice, bob);

  // Register E2EE public keys for both Alice and Bob
  const aliceKey = newPublicKey();
  const bobKey = newPublicKey();
  assert.equal((await api("PUT", "/api/keys/me", { token: alice.token, body: { public_key: aliceKey, backup: "YmFja3VwQQ" } })).status, 204);
  assert.equal((await api("PUT", "/api/keys/me", { token: bob.token, body: { public_key: bobKey, backup: "YmFja3VwQg" } })).status, 204);

  // Send encrypted message + versioned encrypted edit
  const cid = crypto.randomUUID();
  const origMeta = { match_id: matchId, sender_id: alice.id, kind: "text", client_id: cid };
  const origSealed = sealForTest(aliceKey, bobKey, "Secret v0", messageContext(origMeta));
  const sent = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: origSealed.envelope, kind: "text", client_id: cid, encrypted: true },
  });
  assert.equal(sent.status, 201);

  // Plaintext edit on encrypted thread MUST be refused (400 encryption_required)
  const downgradeEdit = await api("PATCH", `/api/matches/${matchId}/messages/${sent.data.id}`, {
    token: alice.token,
    body: { body: "plaintext downgrade", encrypted: false, expected_version: 0 },
  });
  assert.equal(downgradeEdit.status, 400);
  assert.equal(downgradeEdit.data.code, "encryption_required");

  // Proper versioned encrypted edit (edit_version=1) succeeds & opens with versioned context
  const editSealed = sealForTest(aliceKey, bobKey, "Secret v1 edited", messageEditContext(origMeta, 1));
  const edited = await api("PATCH", `/api/matches/${matchId}/messages/${sent.data.id}`, {
    token: alice.token,
    body: { body: editSealed.envelope, encrypted: true, expected_version: 0 },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.edit_version, 1);
  assert.equal(openWithMessageKey(edited.data.body, editSealed.messageKey, messageEditContext(origMeta, 1)), "Secret v1 edited");
  assert.equal(openWithMessageKey(edited.data.body, editSealed.messageKey, messageContext(origMeta)), null, "v0 context must not open v1 edit");

  // Expired media message refuses reactions & pins (410 message_expired)
  const expMsg = (
    await db.query(
      `INSERT INTO messages (match_id, sender_id, body, kind, client_id, encrypted, expires_at)
       VALUES ($1, $2, $3, 'image', $4, false, NOW() - INTERVAL '1 hour')
       RETURNING id`,
      [matchId, alice.id, "/api/media/expired", crypto.randomUUID()]
    )
  ).rows[0];
  assert.equal((await api("PUT", `/api/matches/${matchId}/messages/${expMsg.id}/reaction`, { token: bob.token, body: { emoji: "👍" } })).status, 410);
  assert.equal((await api("POST", `/api/matches/${matchId}/messages/${expMsg.id}/pin`, { token: bob.token })).status, 410);

  // Deleting an image message deletes its ephemeral_media row
  const mediaId = crypto.randomUUID();
  await db.query(
    `INSERT INTO ephemeral_media (id, owner_id, match_id, purpose, media_type, content_type, data, bytes, expires_at)
     VALUES ($1, $2, $3, 'chat', 'image', 'application/octet-stream', $4, 4, NOW() + INTERVAL '12 hours')`,
    [mediaId, alice.id, matchId, Buffer.from([1, 2, 3, 4])]
  );
  const imgCid = crypto.randomUUID();
  const imgSealed = sealForTest(aliceKey, bobKey, JSON.stringify({ url: `/api/media/${mediaId}`, key: "k" }), messageContext({ match_id: matchId, sender_id: alice.id, kind: "image", client_id: imgCid }));
  const imgSent = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: imgSealed.envelope, kind: "image", client_id: imgCid, media_id: mediaId, encrypted: true },
  });
  assert.equal(imgSent.status, 201);
  assert.equal((await api("DELETE", `/api/matches/${matchId}/messages/${imgSent.data.id}`, { token: alice.token })).status, 200);
  assert.equal((await db.query("SELECT id FROM ephemeral_media WHERE id = $1", [mediaId])).rowCount, 0);

  // Typing indicators: authorized delivery, automatic expiry, outsider blocked, and blocked after block
  const aliceSock = await openSocket(alice.token);
  const bobSock = await openSocket(bob.token);
  const carolSock = await openSocket(carol.token);
  try {
    const startP = waitForEvent(bobSock, "typing:start", (e) => e.match_id === matchId && e.user_id === alice.id);
    const autoStopP = waitForEvent(bobSock, "typing:stop", (e) => e.match_id === matchId && e.user_id === alice.id, 2000);
    aliceSock.emit("typing:start", { match_id: matchId });
    const started = await startP;
    assert.ok(started.expires_in_ms >= 500);
    await autoStopP; // auto-expired without explicit typing:stop

    // Outsider Carol typing must NEVER be relayed to Bob
    let leakedTyping = false;
    bobSock.on("typing:start", (e) => {
      if (e.user_id === carol.id) leakedTyping = true;
    });
    carolSock.emit("typing:start", { match_id: matchId });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(leakedTyping, false, "outsider typing must never be delivered");

    // Block ends conversation; subsequent delivery & typing are strictly refused
    assert.equal((await api("POST", "/api/safety/blocks", { token: bob.token, body: { userId: alice.id } })).status, 200);
    const postAfterBlock = await api("POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: origSealed.envelope, client_id: crypto.randomUUID(), encrypted: true },
    });
    assert.equal(postAfterBlock.status, 403);

    let typingAfterBlock = false;
    bobSock.on("typing:start", (e) => {
      if (e.user_id === alice.id) typingAfterBlock = true;
    });
    aliceSock.emit("typing:start", { match_id: matchId });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(typingAfterBlock, false, "no typing events after block");
  } finally {
    aliceSock.disconnect();
    bobSock.disconnect();
    carolSock.disconnect();
  }
});
