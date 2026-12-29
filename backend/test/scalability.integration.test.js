// UPG-10 integration & failure-recovery tests:
//  - Real TWO-INSTANCE Socket.IO delivery over live RESP2 Redis Pub/Sub
//  - Cross-instance atomic one-time socket ticket consumption
//  - Cross-instance instant session revocation disconnect
//  - Redis outage graceful degradation + recovery
//  - Staged BYTEA -> Object Storage migration, SHA-256 verification, legacy fallback & outage handling
//  - Multi-replica worker deduplication via PostgreSQL advisory lock + dead-letter inspection
//  - Backend instance restart + socket reconnect catch-up with zero duplicates
//  - Observability: X-Request-Id, /readyz pool/redis/storage status, Prometheus /metrics
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("UPG-10 scalability integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-10 scalability tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "scale-test-secret-scale-test-secret-12345";
process.env.CORS_ORIGIN = "";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { io: ioClient } = require("socket.io-client");

const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { createTestRedisServer } = require("../infra/redisClient");
const distributedState = require("../infra/distributedState");
const { migrateTable, TABLES } = require("../scripts/migrate-media-to-storage");
const { withAdvisoryLock, inspectDeadLetters } = require("../worker");

// Valid 1x1 PNG bytes
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

let baseA;
let redisSrv;
let redisUrl;

test.before(async () => {
  await db.initDb();
  redisSrv = createTestRedisServer();
  redisUrl = await redisSrv.start();
  await distributedState.initDistributedState({ redisUrl, io });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseA = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await distributedState.closeDistributedState();
  if (redisSrv) await redisSrv.stop().catch(() => {});
  await new Promise((r) => io.close(r));
  await db.close();
});

async function api(baseUrl, method, p, { token, body, rawBody, contentType } = {}) {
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
  const res = await fetch(baseUrl + p, { method, headers, body: payload });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, data, headers: res.headers };
}

async function createEligible(baseUrl, name, { gender = "female", lookingFor = "everyone" } = {}) {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api(baseUrl, "POST", "/api/auth/register", {
    body: { email, password: "Valid#Password123", name, birthdate: "1996-05-15", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Scale tester',
         interests = ARRAY['Music'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, email, token };
}

function spawnSecondInstance(port, redisUrlArg) {
  return new Promise((resolve, reject) => {
    const script = `
      process.env.PORT = "${port}";
      process.env.INSTANCE_ID = "inst-b-${port}";
      const db = require("./db");
      const { server, io } = require("./index");
      const dist = require("./infra/distributedState");
      (async () => {
        await db.initDb();
        await dist.initDistributedState({ redisUrl: process.env.REDIS_URL, io });
        server.listen(${port}, "127.0.0.1", () => {
          console.log("READY:" + server.address().port);
        });
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    const child = spawn(process.execPath, ["-e", script], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        DATABASE_URL: url,
        REDIS_URL: redisUrlArg,
        JWT_SECRET: process.env.JWT_SECRET,
        CORS_ORIGIN: "",
        NODE_ENV: "test",
        API_RATE_LIMIT: "100000",
        AUTH_RATE_LIMIT: "100000",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Instance B startup timed out. stderr=${stderr}`));
    }, 15000);
    child.stdout.on("data", (d) => {
      const s = d.toString();
      const m = /READY:(\d+)/.exec(s);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://127.0.0.1:${m[1]}` });
      }
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0 && code !== null) reject(new Error(`Instance B exited early (${code}): ${stderr}`));
    });
  });
}

function connectSocket(baseUrl, auth) {
  return new Promise((resolve, reject) => {
    const s = ioClient(baseUrl, { auth, transports: ["websocket"], reconnection: false });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
}

test("UPG-10 two-instance Socket.IO delivery, cross-instance atomic ticket, cross-instance disconnect, restart recovery, and Redis outage degradation", async () => {
  const alice = await createEligible(baseA, "Dist Alice", { gender: "female", lookingFor: "male" });
  const bob = await createEligible(baseA, "Dist Bob", { gender: "male", lookingFor: "female" });

  assert.equal((await api(baseA, "POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } })).status, 200);
  const matchRes = await api(baseA, "POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
  const matchId = matchRes.data.activeMatch.match.id;

  // Boot independent Backend Instance B connected to the same PG + same Redis
  let instB = await spawnSecondInstance(0, redisUrl);
  let sockBobB = null;
  try {
    // 1. Cross-instance atomic one-time socket ticket: issued on Instance A, redeemed on Instance B
    const ticketRes = await api(baseA, "POST", "/api/auth/socket-ticket", { token: bob.token });
    assert.equal(ticketRes.status, 200);
    const ticket = ticketRes.data.ticket;

    sockBobB = await connectSocket(instB.baseUrl, { ticket });

    // Replaying the SAME ticket on Instance A MUST be rejected atomically via Redis SET NX PX
    await assert.rejects(() => connectSocket(baseA, { ticket }));

    // 2. Two-instance live message delivery: Alice POSTs on Instance A -> Bob receives on Instance B
    const msgReceivedP = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Cross-instance new_message timed out")), 4000);
      sockBobB.once("new_message", (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });
    const clientId = crypto.randomUUID();
    const sent = await api(baseA, "POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: "Cross-instance hello via Redis backplane", kind: "text", client_id: clientId },
    });
    assert.equal(sent.status, 201);
    const delivered = await msgReceivedP;
    assert.equal(delivered.client_id, clientId);
    assert.equal(delivered.body, "Cross-instance hello via Redis backplane");

    // 3. Retry with same client_id produces zero duplicate messages
    const retry = await api(baseA, "POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: "Cross-instance hello via Redis backplane", kind: "text", client_id: clientId },
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.data.id, sent.data.id);

    // 4. Instance B restart + reconnect + message catch-up
    const disconnectedP = new Promise((resolve) => sockBobB.once("disconnect", resolve));
    instB.child.kill();
    await disconnectedP;
    sockBobB.close();
    sockBobB = null;

    // Message sent while Instance B is down persists cleanly on Instance A
    const offlineMsg = await api(baseA, "POST", `/api/matches/${matchId}/messages`, {
      token: alice.token,
      body: { body: "Sent during instance B restart", kind: "text", client_id: crypto.randomUUID() },
    });
    assert.equal(offlineMsg.status, 201);

    // Restart Instance B and verify Bob reconnects & catches up via REST with zero loss
    instB = await spawnSecondInstance(0, redisUrl);
    sockBobB = await connectSocket(instB.baseUrl, { token: bob.token });
    const catchup = await api(instB.baseUrl, "GET", `/api/matches/${matchId}/messages`, { token: bob.token });
    assert.equal(catchup.status, 200);
    assert.equal(catchup.data.some((m) => m.id === offlineMsg.data.id), true);

    // 5. Cross-instance instant disconnect on logout-all (called on Instance A -> kills socket on Instance B)
    const kickedP = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Cross-instance disconnect timed out")), 4000);
      sockBobB.once("disconnect", (reason) => {
        clearTimeout(t);
        resolve(reason);
      });
    });
    assert.equal((await api(baseA, "POST", "/api/auth/logout-all", { token: bob.token })).status, 200);
    await kickedP;
  } finally {
    if (sockBobB) sockBobB.close();
    if (instB?.child) instB.child.kill();
  }

  // 6. Redis outage test: kill Redis server -> /readyz stays 200 with redis=degraded, core chat works!
  await redisSrv.stop();
  await new Promise((r) => setTimeout(r, 80));
  const readyDegraded = await api(baseA, "GET", "/readyz");
  assert.equal(readyDegraded.status, 200);
  assert.equal(readyDegraded.data.db, "ok");
  assert.equal(readyDegraded.data.redis.status, "degraded");
  assert.ok(readyDegraded.headers.get("x-request-id"), "every response must include X-Request-Id");

  const duringOutage = await api(baseA, "POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: "Core chat works during Redis outage", kind: "text", client_id: crypto.randomUUID() },
  });
  assert.equal(duringOutage.status, 201);
});

test("UPG-10 staged media migration, object storage fallback & outage, worker advisory lock deduplication, and Prometheus /metrics", async () => {
  const alice = await createEligible(baseA, "Media Alice", { gender: "female", lookingFor: "male" });
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-mig-int-"));

  try {
    // 1. Upload private photo in default postgres BYTEA mode
    delete process.env.OBJECT_STORAGE_DRIVER;
    const up1 = await api(baseA, "POST", "/api/private-photos", {
      token: alice.token,
      rawBody: PNG_1PX,
      contentType: "image/png",
    });
    assert.equal(up1.status, 201);
    const photoId = up1.data.id;

    // 2. Run staged migration tool to local_fs with SHA-256 verification (legacy BYTEA preserved!)
    const migEnv = { ...process.env, OBJECT_STORAGE_DRIVER: "local_fs", OBJECT_STORAGE_LOCAL_DIR: storageDir };
    const migRes = await migrateTable(
      TABLES.find((t) => t.name === "private_photos"),
      { dryRun: false, batchSize: 50, env: migEnv }
    );
    assert.ok(migRes.migrated >= 1);
    assert.equal(migRes.verified, migRes.migrated);
    assert.equal(migRes.errors, 0);

    // Confirm legacy BYTEA is STILL present in Postgres (never deleted automatically)
    const dbRow = (await db.query("SELECT storage_driver, storage_key, octet_length(data) AS bytea_len FROM private_photos WHERE id = $1", [photoId])).rows[0];
    assert.equal(dbRow.storage_driver, "local_fs");
    assert.ok(dbRow.storage_key.includes(photoId));
    assert.equal(dbRow.bytea_len, PNG_1PX.length);

    // 3. Serve migrated private photo from local_fs + confirm privacy-safe media_access_audit logged
    process.env.OBJECT_STORAGE_DRIVER = "local_fs";
    process.env.OBJECT_STORAGE_LOCAL_DIR = storageDir;
    const getOk = await fetch(`${baseA}/api/private-photos/${photoId}`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(getOk.status, 200);
    assert.deepEqual(Buffer.from(await getOk.arrayBuffer()), PNG_1PX);

    // 4. Object storage outage on migrated photo -> transparent fallback to preserved legacy BYTEA
    fs.rmSync(storageDir, { recursive: true, force: true });
    const getFallback = await fetch(`${baseA}/api/private-photos/${photoId}`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(getFallback.status, 200);
    assert.deepEqual(Buffer.from(await getFallback.arrayBuffer()), PNG_1PX);

    // 5. Unbacked external object outage -> returns 503 cleanly without crashing backend
    fs.mkdirSync(storageDir, { recursive: true });
    const up2 = await api(baseA, "POST", "/api/private-photos", {
      token: alice.token,
      rawBody: PNG_1PX,
      contentType: "image/png",
    });
    assert.equal(up2.status, 201);
    fs.rmSync(storageDir, { recursive: true, force: true });
    const getOutage = await fetch(`${baseA}/api/private-photos/${up2.data.id}`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(getOutage.status, 503);
    assert.equal((await api(baseA, "GET", "/healthz")).status, 200);

    // Audit records exist for private_photos access without exposing any keys
    await new Promise((r) => setTimeout(r, 40));
    const audits = await db.query("SELECT served_via FROM media_access_audit WHERE media_id = $1", [photoId]);
    assert.ok(audits.rowCount >= 2);
    assert.ok(audits.rows.some((r) => r.served_via === "fallback_bytea"));

    // 6. Worker advisory lock prevents duplicate concurrent maintenance execution
    const testLockKey = 991827364;
    let firstHoldResolve;
    const firstEntered = new Promise((r) => {
      void withAdvisoryLock(testLockKey, async () => {
        r();
        await new Promise((res) => {
          firstHoldResolve = res;
        });
        return "first-done";
      });
    });
    await firstEntered;
    const second = await withAdvisoryLock(testLockKey, async () => "should-not-run");
    assert.equal(second.skipped, true);
    assert.equal(second.reason, "advisory_lock_held");
    firstHoldResolve();

    // Dead-letter inspection helper works cleanly
    const deadLetters = await inspectDeadLetters({ limit: 10 });
    assert.ok(Array.isArray(deadLetters));

    // 7. Prometheus /metrics endpoint returns valid exposition format on loopback
    const metricsRes = await api(baseA, "GET", "/metrics");
    assert.equal(metricsRes.status, 200);
    assert.ok(String(metricsRes.data).includes("dateza_pg_pool_connections"));
    assert.ok(String(metricsRes.data).includes("dateza_http_requests_total"));
    assert.ok(String(metricsRes.data).includes("dateza_notification_outbox_depth"));
  } finally {
    delete process.env.OBJECT_STORAGE_DRIVER;
    delete process.env.OBJECT_STORAGE_LOCAL_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});
