// Spins up an isolated throwaway local PostgreSQL cluster + real Dateza Express/Socket.IO server,
// registers two eligible members, creates a mutual match, and runs `verify-webrtc-web.py`
// (two real Chromium WebRTC peers exchanging live audio + video streams + mid-call block test).
// Never touches production or backend/.env.

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");

async function main() {
  const scratchTemp = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-webrtc-e2e-"));
  const dbEnv = { ...process.env, TEMP: scratchTemp, TMP: scratchTemp, TMPDIR: scratchTemp, TEST_DB_PORT: "54331" };
  const started = spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "start"], {
    cwd: root,
    encoding: "utf8",
    env: dbEnv,
  });
  if (started.status !== 0) {
    console.error("Failed to start throwaway Postgres:", started.stderr || started.stdout);
    process.exit(1);
  }
  const dbUrl = started.stdout.trim().split(/\r?\n/).pop();

  process.env.DATABASE_URL = dbUrl;
  process.env.JWT_SECRET = "webrtc-browser-e2e-secret-webrtc-browser-e2e-123";
  process.env.CORS_ORIGIN = "";
  process.env.NODE_ENV = "test";
  process.env.API_RATE_LIMIT = "100000";
  process.env.AUTH_RATE_LIMIT = "100000";
  process.env.REGISTER_RATE_LIMIT = "100000";
  process.env.CALL_CREATE_RATE_LIMIT = "100000";
  process.env.CALL_ICE_RATE_LIMIT = "100000";
  process.env.WEBRTC_STUN_URLS = "none"; // Host ICE on localhost so test runs deterministically offline in sandbox
  delete process.env.RENDER;
  delete process.env.RESEND_API_KEY;

  const db = require("../db");
  const { server, io } = require("../index");
  const { POLICY_VERSIONS } = require("../policies");

  let exitCode = 1;
  try {
    await db.initDb();
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;

    async function api(method, p, { token, body } = {}) {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const res = await fetch(base + p, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    }

    async function createEligible(name, gender, lookingFor) {
      const email = `${name.toLowerCase()}.${crypto.randomUUID().slice(0, 8)}@example.test`;
      const reg = await api("POST", "/api/auth/register", {
        body: { email, password: "Valid#Password123", name, birthdate: "1996-05-10", accepted_policies: POLICY_VERSIONS },
      });
      if (reg.status !== 201) throw new Error(`Register ${name} failed: ${JSON.stringify(reg)}`);
      await db.query(
        `UPDATE profiles
         SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'WebRTC browser peer',
             interests = ARRAY['Music'], languages = ARRAY['en'],
             relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
             email_verified_at = NOW(), profile_completed_at = NOW()
         WHERE id = $1`,
        [reg.data.user.id, gender, lookingFor]
      );
      return { id: reg.data.user.id, token: reg.data.token };
    }

    const alice = await createEligible("WebRTCAlice", "female", "male");
    const bob = await createEligible("WebRTCBob", "male", "female");
    await api("POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } });
    const matchRes = await api("POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
    const matchId = matchRes.data.activeMatch.match.id;

    exitCode = await new Promise((resolve, reject) => {
      const child = spawn("python", [path.join(__dirname, "verify-webrtc-web.py")], {
        cwd: root,
        stdio: "inherit",
        env: {
          ...process.env,
          WEBRTC_TEST_BASE_URL: base,
          WEBRTC_TEST_ALICE_TOKEN: alice.token,
          WEBRTC_TEST_BOB_TOKEN: bob.token,
          WEBRTC_TEST_BOB_ID: bob.id,
          WEBRTC_TEST_MATCH_ID: matchId,
        },
      });
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });
  } finally {
    await new Promise((r) => io.close(r)).catch(() => {});
    await db.close().catch(() => {});
    spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "stop"], { cwd: root, stdio: "inherit", env: dbEnv });
    try {
      fs.rmSync(scratchTemp, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup warning on Windows
    }
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
