#!/usr/bin/env node
// UPG-10: Empirical EXPLAIN (ANALYZE, BUFFERS) Query Plan Inspector.
// Seeds a representative dataset into an isolated throwaway local PostgreSQL 18 cluster,
// runs ANALYZE, and measures query plans across all 7 UPG-10 §5 query categories.

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");

async function main() {
  const scratchTemp = fs.mkdtempSync(path.join(os.tmpdir(), "dateza-explain-"));
  const dbEnv = { ...process.env, TEMP: scratchTemp, TMP: scratchTemp, TMPDIR: scratchTemp, TEST_DB_PORT: "54332" };
  const started = spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "start"], {
    cwd: root,
    encoding: "utf8",
    env: dbEnv,
  });
  if (started.status !== 0) throw new Error(started.stderr || started.stdout);
  const dbUrl = started.stdout.trim().split(/\r?\n/).pop();

  process.env.DATABASE_URL = dbUrl;
  process.env.JWT_SECRET = "explain-secret-explain-secret-1234567890";
  process.env.NODE_ENV = "test";
  const db = require("../db");

  try {
    await db.initDb();

    // Seed 500 eligible synthetic profiles, 250 active matches, 2500 messages, 500 notifications, 50 reports
    const userIds = [];
    const cities = ["Colombo", "Kandy", "Galle", "Negombo", "Jaffna"];
    const intents = ["long_term", "short_term"];
    for (let i = 0; i < 500; i++) {
      const id = `bench-u-${String(i).padStart(4, "0")}`;
      userIds.push(id);
      const gender = i % 2 === 0 ? "female" : "male";
      const looking = i % 2 === 0 ? "male" : "female";
      await db.query(
        `INSERT INTO profiles (id, email, password, name, birthdate, gender, looking_for, bio, height_cm,
           interests, photos, city, languages, relationship_intention, is_online, is_demo, status,
           email_verified_at, profile_completed_at)
         VALUES ($1, $2, 'x', $3, '1996-05-15', $4, $5, 'Benchmark bio', 170,
           ARRAY['Music','Travel','Photography'], ARRAY['/public/profiles/ivy.png'], $6, ARRAY['en','si'], $7,
           $8, FALSE, 'active', NOW(), NOW())
         ON CONFLICT (id) DO NOTHING`,
        [id, `${id}@bench.invalid`, `Member ${i}`, gender, looking, cities[i % cities.length], intents[i % intents.length], i % 5 === 0]
      );
    }

    const sampleUser = userIds[0];
    const matchIds = [];
    for (let i = 1; i <= 250; i++) {
      const uA = i <= 40 ? sampleUser : userIds[(i * 2) % 500];
      const uB = userIds[(i * 2 + 1) % 500];
      if (uA === uB) continue;
      const mId = `match_bench_${i}`;
      matchIds.push(mId);
      await db.query(
        "INSERT INTO matches (id, user_a, user_b, created_at, expires_at) VALUES ($1, $2, $3, NOW() - ($4 || ' minutes')::interval, NOW() + INTERVAL '30 days') ON CONFLICT DO NOTHING",
        [mId, uA, uB, String(i)]
      );
      for (let m = 0; m < 10; m++) {
        await db.query(
          "INSERT INTO messages (match_id, sender_id, body, kind, client_id) VALUES ($1, $2, 'cipher', 'text', $3)",
          [mId, m % 2 === 0 ? uA : uB, crypto.randomUUID()]
        );
      }
      await db.query("INSERT INTO match_reads (match_id, user_id, last_read_message_id) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING", [mId, uA]);
    }

    for (let i = 0; i < 500; i++) {
      await db.query(
        `INSERT INTO notifications (id, user_id, type, title, body, deep_link, read_at)
         VALUES ($1, $2, 'new_message', 'New message', 'You received a message', '/chat-thread', $3)`,
        [crypto.randomUUID(), i < 120 ? sampleUser : userIds[i % 500], i % 3 === 0 ? new Date() : null]
      );
    }

    for (let i = 0; i < 50; i++) {
      await db.query(
        `INSERT INTO user_reports (id, reporter_id, reported_id, reason, details, evidence, severity, case_status)
         VALUES ($1, $2, $3, 'harassment', 'bench', '{}'::jsonb, $4, 'open')`,
        [crypto.randomUUID(), userIds[i], userIds[(i + 1) % 500], i % 4 === 0 ? "high" : "medium"]
      );
    }

    await db.query("ANALYZE");

    const queries = [
      {
        name: "1. Discovery eligible candidates",
        sql: `SELECT p.id, p.name, p.created_at FROM profiles p
              WHERE p.status = 'active' AND p.profile_completed_at IS NOT NULL
                AND p.email_verified_at IS NOT NULL AND p.deactivated_at IS NULL
                AND p.is_demo = FALSE AND p.id <> $1
                AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swipee_id = p.id)
                AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = $1 AND b.blocked_id = p.id) OR (b.blocker_id = p.id AND b.blocked_id = $1))
              ORDER BY p.created_at DESC, p.id DESC LIMIT 60`,
        params: [sampleUser],
      },
      {
        name: "2. Reciprocal recommendation pool fetch",
        sql: `SELECT p.id, p.gender, p.looking_for, p.interests, p.languages, p.relationship_intention, p.city, p.is_online
              FROM profiles p
              WHERE p.status = 'active' AND p.profile_completed_at IS NOT NULL
                AND p.email_verified_at IS NOT NULL AND p.deactivated_at IS NULL
                AND p.is_demo = FALSE AND p.id <> $1 AND p.gender = 'male' AND p.looking_for IN ('female', 'everyone')
              ORDER BY p.created_at DESC LIMIT 200`,
        params: [sampleUser],
      },
      {
        name: "3. Active match lookup for member",
        sql: `SELECT m.id, m.user_a, m.user_b, m.created_at
              FROM matches m
              WHERE (m.user_a = $1 OR m.user_b = $1) AND m.ended_at IS NULL
              ORDER BY m.created_at DESC LIMIT 50`,
        params: [sampleUser],
      },
      {
        name: "4. Conversation message pagination",
        sql: `SELECT id, sender_id, body, kind, created_at
              FROM messages
              WHERE match_id = $1
              ORDER BY id DESC LIMIT 40`,
        params: [matchIds[0]],
      },
      {
        name: "5. Message read-state retrieval",
        sql: `SELECT match_id, last_read_message_id
              FROM match_reads
              WHERE user_id = $1 AND match_id = $2`,
        params: [sampleUser, matchIds[0]],
      },
      {
        name: "6. Open moderation triage queue",
        sql: `SELECT id, reported_id, reason, severity, created_at
              FROM user_reports
              WHERE reviewed_at IS NULL
              ORDER BY severity, created_at ASC LIMIT 50`,
        params: [],
      },
      {
        name: "7. Notification center retrieval (unread + paginated)",
        sql: `SELECT id, type, title, body, deep_link, read_at, created_at
              FROM notifications
              WHERE user_id = $1
              ORDER BY created_at DESC, id DESC LIMIT 25`,
        params: [sampleUser],
      },
    ];

    const report = [];
    for (const q of queries) {
      const res = await db.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${q.sql}`, q.params);
      const plan = res.rows[0]["QUERY PLAN"][0];
      const collectIndexes = (node, acc = []) => {
        if (!node) return acc;
        if (node["Index Name"]) acc.push(`${node["Node Type"]}(${node["Index Name"]})`);
        else if (node["Node Type"] && /Scan/.test(node["Node Type"])) acc.push(`${node["Node Type"]}(${node["Relation Name"] || ""})`);
        for (const c of node.Plans || []) collectIndexes(c, acc);
        return acc;
      };
      report.push({
        name: q.name,
        execution_ms: Number(plan["Execution Time"].toFixed(3)),
        planning_ms: Number(plan["Planning Time"].toFixed(3)),
        scans: [...new Set(collectIndexes(plan.Plan))],
        rows: plan.Plan["Actual Rows"],
      });
    }

    console.log(JSON.stringify({ dataset: { profiles: 500, matches: matchIds.length, messages: matchIds.length * 10, notifications: 500, reports: 50 }, plans: report }, null, 2));
  } finally {
    await db.close().catch(() => {});
    spawnSync(process.execPath, [path.join(__dirname, "test-db.js"), "stop"], { cwd: root, stdio: "ignore", env: dbEnv });
    try { fs.rmSync(scratchTemp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
