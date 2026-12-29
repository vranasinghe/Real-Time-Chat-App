// Pure database-free unit tests for UPG-10: RESP2 Redis client, distributed state,
// S3/local_fs object storage adapter, checksum verification, fallback safety, and Prometheus metrics.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { RedisConnection, createTestRedisServer, parseRespBuffer, encodeCommand } = require("../infra/redisClient");
const storage = require("../infra/objectStorage");
const metrics = require("../infra/metrics");

test("RESP2 Redis client performs atomic SET NX PX, Pub/Sub delivery, and survives server outage gracefully", async () => {
  const srv = createTestRedisServer();
  const url = await srv.start();
  const cmd = new RedisConnection(url, { subscriber: false, commandTimeoutMs: 500 });
  const sub = new RedisConnection(url, { subscriber: true, commandTimeoutMs: 500 });

  try {
    assert.equal(await cmd.connect(), true);
    assert.equal(await sub.connect(), true);
    assert.equal(await cmd.command("PING"), "PONG");

    // Atomic one-time claim via SET NX PX
    assert.equal(await cmd.command("SET", "dateza:ticket:abc", "1", "PX", "5000", "NX"), "OK");
    assert.equal(await cmd.command("SET", "dateza:ticket:abc", "1", "PX", "5000", "NX"), null);

    // Pub/Sub cross-connection message delivery
    const received = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("pubsub timeout")), 2000);
      sub.once("message", (ch, payload) => {
        clearTimeout(t);
        resolve({ ch, payload });
      });
    });
    await sub.subscribe("dateza:test:ch");
    await new Promise((r) => setTimeout(r, 40));
    await cmd.command("PUBLISH", "dateza:test:ch", JSON.stringify({ hello: "world" }));
    const msg = await received;
    assert.equal(msg.ch, "dateza:test:ch");
    assert.deepEqual(JSON.parse(msg.payload), { hello: "world" });

    // Simulate Redis server outage: commands reject cleanly instead of throwing uncaught exceptions
    await srv.stop();
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(() => cmd.command("PING"));
  } finally {
    cmd.close();
    sub.close();
    await srv.stop().catch(() => {});
  }

  // Round-trip codec check
  const encoded = encodeCommand(["SET", "k", "v"]);
  assert.deepEqual(parseRespBuffer(encoded).value, ["SET", "k", "v"]);
});

test("object storage adapter enforces safe keys, SigV4 short-lived URLs, local_fs checksums, and legacy BYTEA fallback", async () => {
  const key = storage.buildObjectKey("voice", "11111111-2222-3333-4444-555555555555");
  assert.equal(key, "dateza/voice/11111111-2222-3333-4444-555555555555");

  // S3 SigV4 presigned URL has bounded TTL and never contains secret key
  const signed = storage.createPresignedGetUrl(key, {
    env: {
      OBJECT_STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://r2.example.invalid",
      S3_BUCKET: "dateza-private",
      S3_REGION: "auto",
      S3_ACCESS_KEY_ID: "AKIAEXAMPLE123",
      S3_SECRET_ACCESS_KEY: "super-secret-s3-key-never-leak",
    },
    ttlSeconds: 9999, // must clamp to 300s max
  });
  assert.ok(signed && signed.url.startsWith("https://r2.example.invalid/dateza-private/"));
  assert.equal(signed.expires_in_seconds, 300);
  assert.equal(signed.url.includes("super-secret-s3-key-never-leak"), false);
  assert.ok(signed.url.includes("X-Amz-Signature="));

  // local_fs write -> read -> checksum mismatch triggers fallback to legacy BYTEA if present
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-obj-test-"));
  try {
    const env = { OBJECT_STORAGE_DRIVER: "local_fs", OBJECT_STORAGE_LOCAL_DIR: dir };
    const bytes = Buffer.from("encrypted-payload-bytes-0123456789");
    const put = await storage.putObject(key, bytes, { env });
    assert.equal(put.driver, "local_fs");
    assert.equal(put.inlineBytes.length, 0);

    const readOk = await storage.readMediaBytes(
      { storage_driver: "local_fs", storage_key: key, storage_sha256: put.sha256, data: Buffer.alloc(0) },
      { env }
    );
    assert.deepEqual(readOk, bytes);

    // Simulate object storage outage (delete external file) -> falls back transparently to legacy BYTEA
    await storage.deleteObject("local_fs", key, { env });
    const fallbackBytes = Buffer.from("legacy-bytea-copy");
    const readFallback = await storage.readMediaBytes(
      { storage_driver: "local_fs", storage_key: key, storage_sha256: put.sha256, data: fallbackBytes },
      { env }
    );
    assert.deepEqual(readFallback, fallbackBytes);

    // Without legacy BYTEA, outage rejects cleanly
    await assert.rejects(() =>
      storage.readMediaBytes(
        { storage_driver: "local_fs", storage_key: key, storage_sha256: put.sha256, data: Buffer.alloc(0) },
        { env }
      )
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Cloudinary keeps encrypted non-image payloads in the database", async () => {
  const bytes = Buffer.from("encrypted opaque attachment");
  const result = await storage.putObject(storage.buildObjectKey("ephemeral", "12345678"), bytes, {
    contentType: "application/octet-stream",
    env: { OBJECT_STORAGE_DRIVER: "cloudinary" },
  });
  assert.equal(result.driver, "postgres");
  assert.deepEqual(result.inlineBytes, bytes);
  assert.equal(result.key, null);
});

test("observability metrics normalize high-cardinality IDs and render valid Prometheus exposition format", () => {
  metrics.resetMetricsForTest();
  assert.equal(
    metrics.normalizeRoutePath("/api/matches/match_abc-123/messages/42"),
    "/api/matches/:matchId/messages/:num"
  );
  assert.equal(
    metrics.normalizeRoutePath("/api/images/11111111-2222-3333-4444-555555555555"),
    "/api/images/:id"
  );

  metrics.recordHttpRequest("POST", "/api/matches/match_xyz/messages", 201, 18);
  metrics.recordAiRequest("starters", "ok", 12);
  metrics.recordWorkerJob("notification_outbox", "ok");
  metrics.setSocketsConnected(7);

  const prom = metrics.renderPrometheus({
    poolStats: { total: 4, idle: 3, waiting: 0 },
    outboxDepth: { pending: 2, delivered: 15, dead_letter: 0 },
  });
  assert.ok(prom.includes("dateza_sockets_connected 7"));
  assert.ok(prom.includes('dateza_pg_pool_connections{state="total"} 4'));
  assert.ok(prom.includes('dateza_notification_outbox_depth{status="pending"} 2'));
  assert.ok(prom.includes('dateza_http_requests_total{method="POST",route="/api/matches/:matchId/messages",status="2xx"} 1'));
  assert.equal(prom.includes("match_xyz"), false, "raw match IDs must never leak into metric labels");
});
