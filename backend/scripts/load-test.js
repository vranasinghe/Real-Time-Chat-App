#!/usr/bin/env node
// UPG-10: Reproducible Controlled Synthetic Load Test Harness.
// Runs staged workloads (50, 100, 250, 500 concurrent simulated clients) against an isolated
// local Dateza backend + throwaway PostgreSQL 18 cluster.
//
// Measures truthfully (zero fabricated numbers):
//  - P50 / P95 / P99 HTTP response latency (ms)
//  - Total requests, throughput (req/s), HTTP error rate
//  - Real Socket.IO live message delivery latency (P50 / P95 / P99)
//  - Duplicate message count under explicit client_id retry storms (must be 0)
//  - Message loss count across live Socket.IO listeners
//  - Backend RSS & V8 heap memory, CPU usage, PG pool utilization, and worker outbox backlog

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { io: ioClient } = require("socket.io-client");

const root = path.join(__dirname, "..");

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function main() {
  const stages = (process.env.LOAD_STAGES || "50,100,250,500")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => n > 0);
  const poolMax = parseInt(process.env.PG_POOL_MAX, 10) || 20;

  const scratchTemp = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-load-"));
  const dbEnv = { ...process.env, TEMP: scratchTemp, TMP: scratchTemp, TMPDIR: scratchTemp, TEST_DB_PORT: "54333" };
  const started = spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "start"], {
    cwd: root,
    encoding: "utf8",
    env: dbEnv,
  });
  if (started.status !== 0) throw new Error(started.stderr || started.stdout);
  const dbUrl = started.stdout.trim().split(/\r?\n/).pop();

  process.env.DATABASE_URL = dbUrl;
  process.env.PG_POOL_MAX = String(poolMax);
  process.env.JWT_SECRET = "load-test-secret-load-test-secret-123456";
  process.env.CORS_ORIGIN = "";
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = "error";
  process.env.API_RATE_LIMIT = "1000000";
  process.env.AUTH_RATE_LIMIT = "1000000";
  process.env.REGISTER_RATE_LIMIT = "1000000";
  delete process.env.RENDER;
  delete process.env.RESEND_API_KEY;

  const db = require("../db");
  const { server, io } = require("../index");
  const session = require("../session");
  const { processOutboxBatch } = require("../notifications/outboxWorker");

  try {
    await db.initDb();
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;

    // Pre-seed 100 eligible members + 50 active mutual matches for realistic concurrent traffic
    const USER_COUNT = 100;
    const users = [];
    for (let i = 0; i < USER_COUNT; i++) {
      const id = `load-u-${String(i).padStart(3, "0")}`;
      const email = `${id}@load.invalid`;
      await db.query(
        `INSERT INTO profiles (id, email, password, name, birthdate, gender, looking_for, bio, height_cm,
           interests, photos, city, languages, relationship_intention, is_online, is_demo, status,
           email_verified_at, profile_completed_at)
         VALUES ($1, $2, 'x', $3, '1996-05-15', $4, $5, 'Load bio', 170,
           ARRAY['Music','Travel'], ARRAY['/public/profiles/ivy.png'], 'Colombo', ARRAY['en'], 'long_term',
           FALSE, FALSE, 'active', NOW(), NOW())`,
        [id, email, `Load User ${i}`, i % 2 === 0 ? "female" : "male", i % 2 === 0 ? "male" : "female"]
      );
      const token = session.signAccessToken({ id, email, token_version: 0, is_demo: false }, "native");
      users.push({ id, email, token });
    }

    const matches = [];
    for (let i = 0; i < USER_COUNT; i += 2) {
      const mId = `match_load_${i}`;
      await db.query(
        "INSERT INTO matches (id, user_a, user_b, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '30 days')",
        [mId, users[i].id, users[i + 1].id]
      );
      matches.push({ id: mId, a: users[i], b: users[i + 1] });
    }
    await db.query("ANALYZE");

    const results = [];

    for (const concurrency of stages) {
      const latencies = [];
      const deliveryLatencies = [];
      let totalRequests = 0;
      let errorCount = 0;
      let duplicateCount = 0;
      let sentSocketMessages = 0;
      let receivedSocketMessages = 0;
      let peakWaiting = 0;
      let peakTotalConn = 0;

      // Connect 20 live Socket.IO receiver clients to measure real-time delivery latency & loss under load
      const liveCount = Math.min(20, matches.length);
      const liveSockets = [];
      const pendingSentTimes = new Map();

      for (let i = 0; i < liveCount; i++) {
        const pair = matches[i];
        const sock = await new Promise((resolve, reject) => {
          const s = ioClient(base, { auth: { token: pair.b.token }, transports: ["websocket"], reconnection: false });
          s.once("connect", () => resolve(s));
          s.once("connect_error", reject);
        });
        sock.on("new_message", (msg) => {
          const t0 = pendingSentTimes.get(msg.client_id);
          if (t0 !== undefined) {
            deliveryLatencies.push(performance.now() - t0);
            pendingSentTimes.delete(msg.client_id);
            receivedSocketMessages += 1;
          }
        });
        liveSockets.push(sock);
      }

      const poolSampler = setInterval(() => {
        const p = db.getPoolStats();
        if (p.waiting > peakWaiting) peakWaiting = p.waiting;
        if (p.total > peakTotalConn) peakTotalConn = p.total;
      }, 25);

      const cpuStart = process.cpuUsage();
      const wallStart = performance.now();

      async function timedFetch(urlPath, opts) {
        const t0 = performance.now();
        totalRequests += 1;
        try {
          const res = await fetch(base + urlPath, opts);
          const text = await res.text();
          latencies.push(performance.now() - t0);
          if (res.status >= 400) errorCount += 1;
          return { status: res.status, text };
        } catch {
          latencies.push(performance.now() - t0);
          errorCount += 1;
          return { status: 0, text: "" };
        }
      }

      // Each simulated concurrent client executes a mixed realistic burst (discovery + matches + chat + retry + notifications)
      const tasks = Array.from({ length: concurrency }, async (_, idx) => {
        const pair = matches[idx % matches.length];
        const headers = { Authorization: `Bearer ${pair.a.token}`, "Content-Type": "application/json" };

        await timedFetch("/api/profiles/discovery?limit=15", { headers });
        await timedFetch("/api/matches", { headers });
        await timedFetch("/api/notifications?limit=15", { headers });

        const clientId = crypto.randomUUID();
        if (idx < liveCount) {
          pendingSentTimes.set(clientId, performance.now());
          sentSocketMessages += 1;
        }
        const msgBody = JSON.stringify({ body: `load-msg-${concurrency}-${idx}`, kind: "text", client_id: clientId });
        const r1 = await timedFetch(`/api/matches/${pair.id}/messages`, { method: "POST", headers, body: msgBody });

        // Deliberate duplicate-retry check on every 5th client
        if (idx % 5 === 0) {
          const r2 = await timedFetch(`/api/matches/${pair.id}/messages`, { method: "POST", headers, body: msgBody });
          try {
            const j1 = JSON.parse(r1.text);
            const j2 = JSON.parse(r2.text);
            if (j1.id && j2.id && j1.id !== j2.id) duplicateCount += 1;
          } catch {
            // already counted as error if parse failed
          }
        }
      });

      await Promise.all(tasks);
      // Allow brief drain window for final Socket.IO frames
      await new Promise((r) => setTimeout(r, 250));
      clearInterval(poolSampler);

      const wallMs = performance.now() - wallStart;
      const cpuDelta = process.cpuUsage(cpuStart);
      const mem = process.memoryUsage();
      const outboxBefore = (await db.query("SELECT COUNT(*)::int AS n FROM notification_outbox WHERE status = 'pending'")).rows[0].n;
      const workerDrain = await processOutboxBatch(`load-worker-${concurrency}`, { limit: 1000 });

      for (const s of liveSockets) s.close();

      latencies.sort((a, b) => a - b);
      deliveryLatencies.sort((a, b) => a - b);

      results.push({
        concurrency,
        total_requests: totalRequests,
        duration_ms: Number(wallMs.toFixed(1)),
        throughput_rps: Number(((totalRequests / wallMs) * 1000).toFixed(1)),
        errors: errorCount,
        latency_ms: {
          p50: percentile(latencies, 50),
          p95: percentile(latencies, 95),
          p99: percentile(latencies, 99),
          max: percentile(latencies, 100),
        },
        socket_delivery: {
          sent: sentSocketMessages,
          received: receivedSocketMessages,
          loss: Math.max(0, sentSocketMessages - receivedSocketMessages),
          p50_ms: percentile(deliveryLatencies, 50),
          p95_ms: percentile(deliveryLatencies, 95),
          p99_ms: percentile(deliveryLatencies, 99),
        },
        duplicate_messages_on_retry: duplicateCount,
        memory_mb: {
          rss: Number((mem.rss / 1048576).toFixed(1)),
          heap_used: Number((mem.heapUsed / 1048576).toFixed(1)),
        },
        cpu_ms: {
          user: Number((cpuDelta.user / 1000).toFixed(1)),
          system: Number((cpuDelta.system / 1000).toFixed(1)),
        },
        pg_pool: {
          max: poolMax,
          peak_total: peakTotalConn,
          peak_waiting: peakWaiting,
        },
        worker_outbox: {
          pending_before_drain: outboxBefore,
          drained_in_batch: workerDrain.claimed,
        },
      });
    }

    console.log(
      JSON.stringify(
        {
          hardware: {
            platform: os.platform(),
            cpus: os.cpus().length,
            cpu_model: os.cpus()[0]?.model,
            total_mem_gb: Number((os.totalmem() / 1073741824).toFixed(2)),
            node: process.version,
          },
          config: { pg_pool_max: poolMax, seeded_users: USER_COUNT, seeded_matches: matches.length },
          stages: results,
        },
        null,
        2
      )
    );
  } finally {
    await new Promise((r) => io.close(r)).catch(() => {});
    await db.close().catch(() => {});
    spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "stop"], { cwd: root, stdio: "ignore", env: dbEnv });
    try { fs.rmSync(scratchTemp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
