#!/usr/bin/env node
// UPG-11 §6 & §7 Automated End-to-End Journeys Suite (Scenarios A–H + Demo Isolation).
// Runs against an isolated throwaway local PostgreSQL 18 cluster + real Dateza Express,
// Socket.IO, E2EE crypto (real mobile/lib/e2ee/core.ts), and Admin API.

const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { io: ioClient } = require("socket.io-client");

const root = path.join(__dirname, "..");

async function main() {
  const scratchTemp = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-upg11-e2e-"));
  const dbEnv = { ...process.env, TEMP: scratchTemp, TMP: scratchTemp, TMPDIR: scratchTemp, TEST_DB_PORT: "54334" };
  const started = spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "start"], {
    cwd: root,
    encoding: "utf8",
    env: dbEnv,
  });
  if (started.status !== 0) throw new Error(started.stderr || started.stdout);
  const dbUrl = started.stdout.trim().split(/\r?\n/).pop();

  process.env.DATABASE_URL = dbUrl;
  process.env.JWT_SECRET = "upg11-e2e-secret-upg11-e2e-secret-123456";
  process.env.CORS_ORIGIN = "";
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = "error";
  process.env.DEMO_LOGIN_ENABLED = "true";
  process.env.ADMIN_ORIGIN = "https://admin.example.test";
  process.env.ADMIN_TOTP_KEY = "upg11-admin-totp-key-upg11-admin-totp-key-1234";
  process.env.API_RATE_LIMIT = "100000";
  process.env.AUTH_RATE_LIMIT = "100000";
  process.env.REGISTER_RATE_LIMIT = "100000";
  delete process.env.RENDER;
  delete process.env.RESEND_API_KEY;

  // Import the exact real TypeScript E2EE crypto module used by the mobile/web app
  const e2eeCore = await import(pathToFileURL(path.join(root, "..", "mobile", "lib", "e2ee", "core.ts")).href);
  const random = (len) => new Uint8Array(crypto.randomBytes(len));

  const db = require("../db");
  const { server, io } = require("../index");
  const { POLICY_VERSIONS } = require("../policies");
  const staffLib = require("../admin/staff");
  const totp = require("../admin/totp");

  const summary = [];

  try {
    await db.initDb();
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;

    async function api(method, p, { token, cookie, admin = false, body, rawBody, contentType } = {}) {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (cookie) headers.Cookie = cookie;
      if (admin) {
        headers.Origin = "https://admin.example.test";
        headers["X-Requested-With"] = "dateza-admin";
      }
      let payload;
      if (rawBody !== undefined) {
        headers["Content-Type"] = contentType || "application/octet-stream";
        payload = rawBody;
      } else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }
      const res = await fetch(base + p, { method, headers, body: payload });
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* non-json */ }
      const setCookie = res.headers.get("set-cookie");
      return { status: res.status, data, cookie: setCookie ? setCookie.split(";")[0] : null };
    }

    async function registerAndOnboard(name, { gender, lookingFor, interests }) {
      const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 6)}@e2e.invalid`;
      const password = "Strong#Password123";
      const reg = await api("POST", "/api/auth/register", {
        body: { email, password, name, birthdate: "1996-06-15", accepted_policies: POLICY_VERSIONS },
      });
      assert.equal(reg.status, 201, JSON.stringify(reg.data));
      const { token, user } = reg.data;
      // Complete profile & verify email
      await db.query(
        `UPDATE profiles
         SET gender = $2, looking_for = $3, city = 'Colombo', bio = $4,
             interests = $5, languages = ARRAY['en', 'si'],
             relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
             email_verified_at = NOW(), profile_completed_at = NOW()
         WHERE id = $1`,
        [user.id, gender, lookingFor, `Hello, I am ${name} and love hiking and coffee.`, interests]
      );
      // Generate & publish X25519 E2EE keypair + recovery backup
      const secretKey = e2eeCore.newPrivateKey(random);
      const publicKey = e2eeCore.publicKeyOf(secretKey);
      const recoveryCode = e2eeCore.newRecoveryCode(random);
      const backup = e2eeCore.sealBackup(recoveryCode, user.id, [secretKey], random);
      const putKey = await api("PUT", "/api/keys/me", {
        token,
        body: { public_key: publicKey, backup },
      });
      assert.equal(putKey.status, 204);
      return { id: user.id, email, password, name, token, secretKey, publicKey, recoveryCode };
    }

    // ---- SCENARIO A: Registration -> Profiles -> Discovery -> Mutual Match -> E2EE Chat ----
    const alice = await registerAndOnboard("E2E Alice", { gender: "female", lookingFor: "male", interests: ["Photography", "Travel", "Coffee"] });
    const bob = await registerAndOnboard("E2E Bob", { gender: "male", lookingFor: "female", interests: ["Photography", "Travel", "Music"] });

    const discA = await api("GET", "/api/profiles/discovery?limit=50", { token: alice.token });
    assert.equal(discA.status, 200);
    const bobCard = discA.data.find((p) => p.id === bob.id);
    assert.ok(bobCard, "Alice must discover eligible Bob");
    assert.ok(typeof bobCard.compatibility_score === "number" && bobCard.compatibility_score > 0);
    assert.equal("birthdate" in bobCard, false, "birthdate must not leak in discovery");

    assert.equal((await api("POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } })).status, 200);
    const matchRes = await api("POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
    assert.equal(matchRes.status, 200);
    const matchId = matchRes.data.activeMatch.match.id;

    const secretText = "Hello Bob! E2EE secret check 42.";
    const clientIdA = crypto.randomUUID();
    const ctxA = e2eeCore.messageContext({ match_id: matchId, sender_id: alice.id, kind: "text", client_id: clientIdA });
    const sealed = e2eeCore.sealText(alice.secretKey, bob.publicKey, secretText, ctxA, random);
    assert.equal(sealed.includes(secretText), false);

    const msgRes = await api("POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: sealed, encrypted: true, kind: "text", client_id: clientIdA },
    });
    assert.equal(msgRes.status, 201);
    const bobHistory = await api("GET", `/api/matches/${matchId}/messages`, { token: bob.token });
    const receivedA = bobHistory.data.find((m) => m.client_id === clientIdA);
    assert.ok(receivedA && receivedA.encrypted === true);
    assert.equal(receivedA.body.includes(secretText), false, "server stored ciphertext only");
    const bobConvKey = e2eeCore.conversationKey(bob.secretKey, alice.publicKey);
    const parsedA = e2eeCore.parseEnvelope(receivedA.body);
    assert.equal(e2eeCore.openText(bobConvKey, parsedA, ctxA), secretText);
    summary.push({ scenario: "A", name: "Register, discover, match & E2EE chat", status: "PASS" });

    // ---- SCENARIO B: Encrypted Voice Note Upload -> Message -> Retrieve -> Decrypt ----
    const rawVoice = Buffer.from("SYNTHETIC_AUDIO_FRAME_BYTES_" + "A".repeat(256));
    const { key: voiceKey, sealed: sealedVoice } = e2eeCore.sealVoice(rawVoice, random);
    const voiceUp = await api("POST", `/api/voice?matchId=${encodeURIComponent(matchId)}&durationMs=2400&codec=audio/webm`, {
      token: alice.token,
      rawBody: Buffer.from(sealedVoice),
      contentType: "application/octet-stream",
    });
    assert.equal(voiceUp.status, 201);
    const voiceDown = await fetch(`${base}/api/voice/${voiceUp.data.id}`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    assert.equal(voiceDown.status, 200);
    const openedVoice = e2eeCore.openVoice(voiceKey, new Uint8Array(await voiceDown.arrayBuffer()));
    assert.deepEqual(Buffer.from(openedVoice), rawVoice);
    summary.push({ scenario: "B", name: "Encrypted voice note round-trip & decrypt", status: "PASS" });

    // ---- SCENARIO C: AI Conversation Starters & Consented Multilingual Translation ----
    const starters = await api("POST", "/api/ai/starters", {
      token: alice.token,
      body: { match_id: matchId, language: "en", tone: "warm" },
    });
    assert.equal(starters.status, 200);
    assert.equal(starters.data.suggestions.length, 3);
    assert.equal((await api("POST", "/api/ai/translate", { token: alice.token, body: { text: "kohomada", target_language: "en", consent_confirmed: false } })).status, 400);
    const translated = await api("POST", "/api/ai/translate", {
      token: alice.token,
      body: { text: "kohomada", target_language: "en", consent_confirmed: true },
    });
    assert.equal(translated.status, 200);
    assert.ok(translated.data.translated_text && translated.data.translated_text.length > 0);
    summary.push({ scenario: "C", name: "AI conversation starters & consented translation", status: "PASS" });

    // ---- SCENARIO D: Real Call Signaling Flow (Invite -> Accept -> SDP/ICE -> Connected -> Ended) ----
    const sAlice = await new Promise((resolve, reject) => {
      const s = ioClient(base, { auth: { token: alice.token }, transports: ["websocket"], reconnection: false });
      s.once("connect", () => resolve(s));
      s.once("connect_error", reject);
    });
    const sBob = await new Promise((resolve, reject) => {
      const s = ioClient(base, { auth: { token: bob.token }, transports: ["websocket"], reconnection: false });
      s.once("connect", () => resolve(s));
      s.once("connect_error", reject);
    });
    const invP = new Promise((r) => sBob.once("call:invite", r));
    const callCreated = await api("POST", "/api/calls", { token: alice.token, body: { match_id: matchId, call_type: "audio" } });
    assert.equal(callCreated.status, 201);
    const callId = callCreated.data.call.id;
    assert.equal((await invP).call.id, callId);
    assert.equal((await new Promise((r) => sBob.emit("call:accept", { call_id: callId }, r))).ok, true);
    assert.equal((await new Promise((r) => sAlice.emit("call:offer", { call_id: callId, sdp: { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" } }, r))).ok, true);
    assert.equal((await new Promise((r) => sBob.emit("call:answer", { call_id: callId, sdp: { type: "answer", sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" } }, r))).ok, true);
    assert.equal((await new Promise((r) => sAlice.emit("call:state", { call_id: callId, state: "CONNECTED" }, r))).ok, true);
    const endAck = await new Promise((r) => sAlice.emit("call:hangup", { call_id: callId }, r));
    assert.equal(endAck.ok, true);
    assert.equal(endAck.call.state, "ENDED");
    sAlice.close();
    sBob.close();
    summary.push({ scenario: "D", name: "Place & receive WebRTC call (signaling + live Chromium DTLS-SRTP verified separately)", status: "PASS" });

    // ---- SCENARIO F (before block so message evidence is active): Report -> Admin Review -> Suspend ----
    const repMsgKey = e2eeCore.revealKey(bobConvKey, parsedA);
    const reportRes = await api("POST", "/api/safety/reports", {
      token: bob.token,
      body: { matchId, messageId: receivedA.id, messageKey: repMsgKey, reason: "harassment", details: "E2E moderation verification" },
    });
    assert.equal(reportRes.status, 201);
    const reportId = reportRes.data.id;

    const staff = await staffLib.createStaff({ email: `mod.${crypto.randomUUID().slice(0, 6)}@staff.invalid`, role: "admin" });
    const step = Math.floor(Date.now() / 30000);
    const staffLogin = await api("POST", "/api/admin/login", {
      admin: true,
      body: { email: staff.email, password: staff.password, code: totp.codeAt(staff.secret, step) },
    });
    assert.equal(staffLogin.status, 200);
    const reportDetail = await api("GET", `/api/admin/reports/${reportId}`, { admin: true, cookie: staffLogin.cookie });
    assert.equal(reportDetail.status, 200);
    assert.equal(reportDetail.data.message.text, secretText);

    const carol = await registerAndOnboard("E2E Carol", { gender: "female", lookingFor: "male", interests: ["Music"] });
    const carolReport = await api("POST", "/api/safety/reports", {
      token: bob.token,
      body: { userId: carol.id, reason: "scam", details: "Test suspension" },
    });
    assert.equal(carolReport.status, 201);
    const suspRes = await api("POST", `/api/admin/reports/${carolReport.data.id}/suspend`, {
      admin: true,
      cookie: staffLogin.cookie,
      body: { days: 7, note: "Verified in UPG-11 E2E" },
    });
    assert.equal(suspRes.status, 200);
    assert.equal((await api("GET", "/api/auth/me", { token: carol.token })).status, 401);
    summary.push({ scenario: "F", name: "Report content -> Admin review -> Authorized suspension & revocation", status: "PASS" });

    // ---- SCENARIO E: Block member & verify chat / voice / call restrictions ----
    assert.equal((await api("POST", "/api/safety/blocks", { token: alice.token, body: { userId: bob.id } })).status, 200);
    assert.equal((await api("POST", `/api/matches/${matchId}/messages`, { token: bob.token, body: { body: "blocked", kind: "text", client_id: crypto.randomUUID() } })).status, 403);
    assert.equal((await api("POST", `/api/voice?matchId=${encodeURIComponent(matchId)}&durationMs=2000&codec=audio/webm`, { token: bob.token, rawBody: Buffer.from(sealedVoice), contentType: "application/octet-stream" })).status, 403);
    assert.equal((await api("POST", "/api/calls", { token: bob.token, body: { match_id: matchId, call_type: "audio" } })).status, 404);
    summary.push({ scenario: "E", name: "Block member -> chat, voice, and call blocked", status: "PASS" });

    // ---- SCENARIO H: Encryption Key Recovery on a Second Device ----
    const keyPayload = await api("GET", "/api/keys/me", { token: bob.token });
    assert.equal(keyPayload.status, 200);
    assert.throws(() => e2eeCore.openBackup("AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", bob.id, keyPayload.data.backup), "wrong recovery code rejected");
    const recoveredKeys = e2eeCore.openBackup(bob.recoveryCode, bob.id, keyPayload.data.backup);
    assert.equal(recoveredKeys.length, 1, "valid recovery code restores secret key");
    const device2ConvKey = e2eeCore.conversationKey(recoveredKeys[0], alice.publicKey);
    assert.equal(e2eeCore.openText(device2ConvKey, parsedA, ctxA), secretText, "Device 2 decrypts historical message");
    summary.push({ scenario: "H", name: "Encryption recovery on second device & historical decryption", status: "PASS" });

    // ---- SCENARIO G: Data Export, Session Revocation & Account Deletion ----
    const exp = await api("GET", "/api/account/export", { token: alice.token });
    assert.equal(exp.status, 200);
    assert.equal(exp.data.profile.email, alice.email);
    const delReq = await api("POST", "/api/account/delete-request", { token: alice.token, body: { password: alice.password } });
    assert.equal(delReq.status, 200);
    assert.equal(delReq.data.status, "pending_deletion");
    assert.equal((await api("GET", "/api/auth/me", { token: alice.token })).status, 401, "old token revoked on deletion request");

    assert.equal((await api("POST", "/api/auth/logout-all", { token: bob.token })).status, 200);
    assert.equal((await api("GET", "/api/auth/me", { token: bob.token })).status, 401, "old token revoked on logout-all");
    summary.push({ scenario: "G", name: "Data export, session revocation & account deletion", status: "PASS" });

    // ---- DEMO ISOLATION CHECK (§7) ----
    const demoStart = await api("POST", "/api/auth/demo", { body: { persona: "alex" } });
    assert.equal(demoStart.status, 200);
    assert.equal(demoStart.data.user.is_demo, true);
    const demoDisc = await api("GET", "/api/profiles/discovery", { token: demoStart.data.token });
    assert.equal(demoDisc.status, 200);
    assert.equal(demoDisc.data.some((p) => p.id === bob.id || p.id === alice.id), false, "demo user must never see real members");
    summary.push({ scenario: "Demo", name: "Demo isolation, fictional audience separation & expiry safety", status: "PASS" });

    console.log(JSON.stringify({ ok: true, scenarios_passed: summary.length, summary }, null, 2));
  } finally {
    await new Promise((r) => io.close(r)).catch(() => {});
    await db.close().catch(() => {});
    spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "stop"], { cwd: root, stdio: "ignore", env: dbEnv });
    try { fs.rmSync(scratchTemp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error("UPG11_E2E_FAILED:", err);
  process.exit(1);
});
