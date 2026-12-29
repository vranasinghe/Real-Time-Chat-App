// UPG-05 integration tests: encrypted voice note round-trip, plaintext audio rejection,
// oversized/invalid uploads, unauthorized download, expired voice notes, blocked user,
// duplicate send idempotency, deletion cleanup, and consent/timeout/language transcription tests.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("encrypted voice integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-05 integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "voice-test-secret-voice-test-secret-123456";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.VOICE_UPLOAD_RATE_LIMIT = "100000";
process.env.TRANSCRIBE_RATE_LIMIT = "100000";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { messageContext, openWithMessageKey } = require("../messageEnvelope");
const { cleanupExpiredVoiceNotes, MAX_VOICE_ENCRYPTED_BYTES } = require("../voiceNotes");
const tr = require("../transcription");
const { sealForTest, newPublicKey } = require("./sealForTest");

let base;

test.before(async () => {
  await db.initDb();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  tr.setTranscriptionProvider(new tr.DisabledTranscriptionProvider());
  await new Promise((r) => io.close(r));
  await db.close();
});

async function api(method, path, { token, body, rawBody, contentType } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    headers["Content-Type"] = contentType || "application/octet-stream";
    payload = rawBody;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + path, { method, headers, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  let data = buf;
  if ((res.headers.get("content-type") || "").includes("json")) {
    try { data = JSON.parse(buf.toString("utf8")); } catch { /* ignore */ }
  }
  return { status: res.status, data, headers: res.headers };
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
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Voice tester',
         interests = ARRAY['Music'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, token };
}

async function matchPair(a, b) {
  assert.equal((await api("POST", "/api/swipes", { token: a.token, body: { swipee_id: b.id, direction: "like" } })).status, 200);
  const res = await api("POST", "/api/swipes", { token: b.token, body: { swipee_id: a.id, direction: "like" } });
  assert.equal(res.status, 200);
  return res.data.activeMatch.match.id;
}

/** Local helper mirroring mobile/lib/e2ee/core.ts `sealVoice` / `openVoice` using Node crypto. */
function sealVoiceNode(plainBuf) {
  const key = crypto.randomBytes(32);
  const expanded = Buffer.from(crypto.hkdfSync("sha256", key, "", "dateza-e2ee-v1 seal", 32 + 12 + 32));
  const cipher = crypto.createCipheriv("chacha20-poly1305", expanded.subarray(0, 32), expanded.subarray(32, 44), { authTagLength: 16 });
  cipher.setAAD(Buffer.from("dateza-voice-v1", "utf8"));
  const enc = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    key: key.toString("base64url"),
    sealed: Buffer.concat([expanded.subarray(44, 76), enc, tag]),
  };
}

function openVoiceNode(keyB64, sealedBuf) {
  const key = Buffer.from(keyB64, "base64url");
  const expanded = Buffer.from(crypto.hkdfSync("sha256", key, "", "dateza-e2ee-v1 seal", 32 + 12 + 32));
  if (!crypto.timingSafeEqual(expanded.subarray(44, 76), sealedBuf.subarray(0, 32))) {
    throw new Error("Wrong key");
  }
  const decipher = crypto.createDecipheriv("chacha20-poly1305", expanded.subarray(0, 32), expanded.subarray(32, 44), { authTagLength: 16 });
  decipher.setAAD(Buffer.from("dateza-voice-v1", "utf8"));
  decipher.setAuthTag(sealedBuf.subarray(sealedBuf.length - 16));
  return Buffer.concat([decipher.update(sealedBuf.subarray(32, sealedBuf.length - 16)), decipher.final()]);
}

test("encrypted voice message full round-trip, validation, duplicate send, unauthorized download, expiry, and block", async () => {
  const alice = await createEligible("Voice Alice", "female", "male");
  const bob = await createEligible("Voice Bob", "male", "female");
  const carol = await createEligible("Voice Carol Outsider", "female", "male");
  const matchId = await matchPair(alice, bob);

  const aliceKey = newPublicKey();
  const bobKey = newPublicKey();
  assert.equal((await api("PUT", "/api/keys/me", { token: alice.token, body: { public_key: aliceKey, backup: "YmFja3VwQQ" } })).status, 204);
  assert.equal((await api("PUT", "/api/keys/me", { token: bob.token, body: { public_key: bobKey, backup: "YmFja3VwQg" } })).status, 204);

  // 1. Plaintext audio uploads are strictly rejected (wrong Content-Type AND magic bytes)
  const wavPlain = Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), crypto.randomBytes(120)]);
  assert.equal(
    (await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=audio/webm`, { token: alice.token, rawBody: wavPlain, contentType: "audio/webm" })).status,
    400
  );
  const badMagic = await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=audio/webm`, {
    token: alice.token, rawBody: wavPlain, contentType: "application/octet-stream",
  });
  assert.equal(badMagic.status, 400);
  assert.equal(badMagic.data.code, "plaintext_audio_rejected");

  // 2. Invalid codec, invalid duration, too-small payload, oversized payload rejected
  const sampleAudio = Buffer.concat([Buffer.from("OggS\x00\x02voice-sample-bytes"), crypto.randomBytes(512)]);
  const { key: voiceKey, sealed: sealedVoice } = sealVoiceNode(sampleAudio);

  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=video/mp4`, { token: alice.token, rawBody: sealedVoice })).status, 400);
  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=100&codec=audio/webm`, { token: alice.token, rawBody: sealedVoice })).status, 400);
  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=180000&codec=audio/webm`, { token: alice.token, rawBody: sealedVoice })).status, 400);
  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=audio/webm`, { token: alice.token, rawBody: Buffer.alloc(30, 1) })).status, 400);
  assert.equal(
    (await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=audio/webm`, { token: alice.token, rawBody: Buffer.alloc(MAX_VOICE_ENCRYPTED_BYTES + 10, 7) })).status,
    413
  );

  // Outsider Carol cannot upload to Alice/Bob match
  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=4000&codec=audio/webm`, { token: carol.token, rawBody: sealedVoice })).status, 403);

  // 3. Valid encrypted upload + E2EE voice message send + duplicate client_id retry
  const up = await api("POST", `/api/voice?matchId=${matchId}&durationMs=5200&codec=audio/webm`, {
    token: alice.token,
    rawBody: sealedVoice,
  });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const voiceId = up.data.id;

  // Verify DB stores ONLY ciphertext (not plaintext OggS bytes)
  const storedRow = (await db.query("SELECT content_type, data FROM encrypted_voice_notes WHERE id = $1", [voiceId])).rows[0];
  assert.equal(storedRow.content_type, "application/octet-stream");
  assert.equal(storedRow.data.includes(Buffer.from("voice-sample-bytes")), false, "plaintext audio must never be stored in DB");

  // Unencrypted voice message rejected even with valid voice_note_id
  assert.equal(
    (await api("POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: "plain", kind: "voice", encrypted: false, voice_note_id: voiceId, client_id: crypto.randomUUID() },
    })).status,
    400
  );

  const clientId = crypto.randomUUID();
  const payloadJson = JSON.stringify({ id: voiceId, key: voiceKey, codec: "audio/webm", duration_ms: 5200, waveform: [0.2, 0.7, 0.5] });
  const env = sealForTest(aliceKey, bobKey, payloadJson, messageContext({ match_id: matchId, sender_id: alice.id, kind: "voice", client_id: clientId }));

  const msgRes = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: env.envelope, kind: "voice", client_id: clientId, voice_note_id: voiceId, encrypted: true },
  });
  assert.equal(msgRes.status, 201, JSON.stringify(msgRes.data));
  assert.equal(msgRes.data.kind, "voice");
  assert.equal(msgRes.data.voice_note_id, voiceId);
  assert.equal(msgRes.data.voice_duration_ms, 5200);

  // Thread fetch & conversation preview both project kind === "voice"; voice messages are not editable
  const listRes = await api("GET", `/api/matches/${matchId}/messages`, { token: bob.token });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.data.find((m) => m.id === msgRes.data.id)?.kind, "voice");
  const convRes = await api("GET", "/api/matches", { token: bob.token });
  assert.equal(convRes.status, 200);
  assert.equal(convRes.data.find((c) => c.id === matchId)?.last_message?.kind, "voice");
  const editVoiceRes = await api("PATCH", `/api/matches/${matchId}/messages/${msgRes.data.id}`, {
    token: alice.token,
    body: { body: env.envelope, encrypted: true },
  });
  assert.equal(editVoiceRes.status, 400);
  assert.equal(editVoiceRes.data.code, "not_editable");

  // Duplicate send returns original 200 (zero duplicate message)
  const dupRes = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: env.envelope, kind: "voice", client_id: clientId, voice_note_id: voiceId, encrypted: true },
  });
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.data.id, msgRes.data.id);
  assert.equal(dupRes.data.kind, "voice");

  // 4. Recipient Bob downloads ciphertext, decrypts message envelope + voice bytes -> exact match!
  const dlBob = await api("GET", `/api/voice/${voiceId}`, { token: bob.token });
  assert.equal(dlBob.status, 200);
  assert.equal(dlBob.headers.get("content-type"), "application/octet-stream");
  const openedPayload = JSON.parse(openWithMessageKey(msgRes.data.body, env.messageKey, messageContext({ match_id: matchId, sender_id: alice.id, kind: "voice", client_id: clientId })));
  const decryptedAudio = openVoiceNode(openedPayload.key, dlBob.data);
  assert.deepEqual(decryptedAudio, sampleAudio, "decrypted voice bytes must match sender's original recording byte-for-byte");

  // 5. Outsider Carol cannot download the voice note
  assert.equal((await api("GET", `/api/voice/${voiceId}`, { token: carol.token })).status, 404);

  // 6. Expired voice note returns 404 on download and is cleaned up by cleanupExpiredVoiceNotes
  const expUp = await api("POST", `/api/voice?matchId=${matchId}&durationMs=3000&codec=audio/ogg`, {
    token: alice.token,
    rawBody: sealedVoice,
  });
  assert.equal(expUp.status, 201);
  await db.query("UPDATE encrypted_voice_notes SET expires_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [expUp.data.id]);
  assert.equal((await api("GET", `/api/voice/${expUp.data.id}`, { token: bob.token })).status, 404);
  const expMsg = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: env.envelope, kind: "voice", client_id: crypto.randomUUID(), voice_note_id: expUp.data.id, encrypted: true },
  });
  assert.equal(expMsg.status, 400);
  const cleaned = await cleanupExpiredVoiceNotes(io);
  assert.ok(cleaned.notes >= 1);

  // 7. Blocking immediately revokes voice note download & future uploads
  assert.equal((await api("POST", "/api/safety/blocks", { token: bob.token, body: { userId: alice.id } })).status, 200);
  assert.equal((await api("GET", `/api/voice/${voiceId}`, { token: bob.token })).status, 404);
  assert.equal((await api("POST", `/api/voice?matchId=${matchId}&durationMs=3000&codec=audio/webm`, { token: alice.token, rawBody: sealedVoice })).status, 403);
});

test("optional transcription enforces consent, language validation, fail-closed default, timeout handling, and zero storage", async () => {
  const alice = await createEligible("Transcribe Alice", "female", "male");
  const sampleB64 = Buffer.from("OggS\x00\x02mock-speech-audio").toString("base64");

  // Status discloses disabled state truthfully
  const st = await api("GET", "/api/voice/transcribe/status", { token: alice.token });
  assert.equal(st.status, 200);
  assert.equal(st.data.enabled, false);
  assert.equal(st.data.retention_policy, "ephemeral_no_server_storage");

  // Missing explicit consent -> 400 consent_required
  const noConsent = await api("POST", "/api/voice/transcribe", {
    token: alice.token,
    body: { audio_base64: sampleB64, codec: "audio/ogg", language: "en", consent_confirmed: false },
  });
  assert.equal(noConsent.status, 400);
  assert.equal(noConsent.data.code, "consent_required");

  // Unsupported language -> 400 unsupported_language
  const badLang = await api("POST", "/api/voice/transcribe", {
    token: alice.token,
    body: { audio_base64: sampleB64, codec: "audio/ogg", language: "de", consent_confirmed: true },
  });
  assert.equal(badLang.status, 400);
  assert.equal(badLang.data.code, "unsupported_language");

  // Default disabled provider -> 503 transcription_not_configured
  const disabledRes = await api("POST", "/api/voice/transcribe", {
    token: alice.token,
    body: { audio_base64: sampleB64, codec: "audio/ogg", language: "en", consent_confirmed: true },
  });
  assert.equal(disabledRes.status, 503);
  assert.equal(disabledRes.data.code, "transcription_not_configured");

  // Simulated timeout provider -> 504 transcription_timeout
  tr.setTranscriptionProvider({
    name: "test-timeout",
    configured: true,
    async transcribe() {
      throw new tr.TranscriptionError("Timed out", "transcription_timeout", 504);
    },
  });
  const timeoutRes = await api("POST", "/api/voice/transcribe", {
    token: alice.token,
    body: { audio_base64: sampleB64, codec: "audio/ogg", language: "en", consent_confirmed: true },
  });
  assert.equal(timeoutRes.status, 504);
  assert.equal(timeoutRes.data.code, "transcription_timeout");

  // Simulated provider returning Sinhala explicitly marks experimental unverified status & stored=false
  tr.setTranscriptionProvider({
    name: "test-mock",
    configured: true,
    async transcribe({ language }) {
      return { text: "sample", language, model: "test-whisper", provider: "test-mock" };
    },
  });
  const siRes = await api("POST", "/api/voice/transcribe", {
    token: alice.token,
    body: { audio_base64: sampleB64, codec: "audio/ogg", language: "si", consent_confirmed: true },
  });
  assert.equal(siRes.status, 200);
  assert.equal(siRes.data.stored, false);
  assert.match(siRes.data.language_evaluation_status, /unverified|native_review/i);
  tr.setTranscriptionProvider(new tr.DisabledTranscriptionProvider());
});
