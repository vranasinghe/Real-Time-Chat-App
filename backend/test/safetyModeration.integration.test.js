// UPG-07 security & moderation integration tests:
// - Unauthorized evidence access
// - Report spam & duplicate report idempotency & distinct-reporter risk escalation
// - Moderator privilege escalation prevention (ban/reinstate/purge/overturn account appeal/audit log)
// - Demo evidence isolation
// - Moderation bypass prevention (quarantined photo returns 404)
// - Unsafe media uploads (SVG rejected, PNG EXIF stripped, video stories disabled 403)
// - Story audience control (`stories_matches_only`), block management, mutes, and member appeals
// - Evidence deletion & retention workflow (closed report purge with TOTP)
// - E2EE chat photo uploads remain unaffected
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("UPG-07 safety & moderation integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-07 integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "safety-test-secret-safety-test-secret-1234";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.ADMIN_ORIGIN = "https://admin.example.test";
process.env.ADMIN_TOTP_KEY = "admin-totp-key-admin-totp-key-1234567890";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;
delete process.env.VIDEO_STORIES_ENABLED;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const staffLib = require("../admin/staff");
const totp = require("../admin/totp");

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

async function api(method, path, { token, cookie, body, rawBody, contentType, admin = false } = {}) {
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
  const res = await fetch(base + path, { method, headers, body: payload });
  const setCookie = res.headers.get("set-cookie");
  const buf = Buffer.from(await res.arrayBuffer());
  let data = buf;
  if ((res.headers.get("content-type") || "").includes("json")) {
    try { data = JSON.parse(buf.toString("utf8")); } catch { /* ignore */ }
  }
  return { status: res.status, data, buf, headers: res.headers, cookie: setCookie ? setCookie.split(";")[0] : null };
}

async function createEligible(name, { gender = "female", lookingFor = "everyone", isDemo = false } = {}) {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: { email, password: "Valid#Password123", name, birthdate: "1996-05-15", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Safety test member',
         interests = ARRAY['Coffee'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         is_demo = $4, email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor, isDemo]
  );
  return { id: user.id, email, token };
}

async function matchPair(a, b) {
  assert.equal((await api("POST", "/api/swipes", { token: a.token, body: { swipee_id: b.id, direction: "like" } })).status, 200);
  const res = await api("POST", "/api/swipes", { token: b.token, body: { swipee_id: a.id, direction: "like" } });
  assert.equal(res.status, 200);
  return res.data.activeMatch.match.id;
}

async function createStaffAndLogin(role) {
  const email = `${role}.${crypto.randomUUID().slice(0, 8)}@staff.example.test`;
  const created = await staffLib.createStaff({ email, role });
  const baseStep = Math.floor(Date.now() / 30000);
  const codeAt = (offset) => totp.codeAt(created.secret, baseStep + offset);
  let login = await api("POST", "/api/admin/login", {
    admin: true,
    body: { email, password: created.password, code: codeAt(-1) },
  });
  if (login.status === 401) {
    // Handle rare 30s TOTP boundary roll between code generation and server check
    const freshStep = Math.floor(Date.now() / 30000);
    login = await api("POST", "/api/admin/login", {
      admin: true,
      body: { email, password: created.password, code: totp.codeAt(created.secret, freshStep - 1) },
    });
  }
  assert.equal(login.status, 200, JSON.stringify(login.data));
  return { id: created.id, email, role, cookie: login.cookie, codeAt };
}

function makePngWithExif(secretText) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) {
      c ^= b[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(4, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.alloc(5 * 4, 100);
  for (let y = 0; y < 4; y++) raw[y * 5] = 0;
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("eXIf", Buffer.from("Exif\0\0" + secretText)),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("UPG-07 media moderation: EXIF stripping, unsafe SVG rejection, video story disabled 403, quarantine bypass blocked, and E2EE unaffected", async () => {
  const alice = await createEligible("Media Alice");
  const bob = await createEligible("Media Bob", { gender: "male" });
  const carol = await createEligible("Media Carol", { gender: "female" });
  const matchId = await matchPair(alice, bob);
  const mod = await createStaffAndLogin("moderator");

  // 1. Unsafe SVG rejected on /api/images
  const svgRes = await api("POST", "/api/images", {
    token: alice.token,
    body: { data: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64") },
  });
  assert.equal(svgRes.status, 400);

  // 2. PNG with embedded EXIF GPS is accepted AND stripped cleanly on storage
  const dirtyPng = makePngWithExif("EXIF-GPS-SECRET-999");
  const upImg = await api("POST", "/api/images", {
    token: alice.token,
    body: { data: dirtyPng.toString("base64") },
  });
  assert.equal(upImg.status, 201, JSON.stringify(upImg.data));
  assert.equal(upImg.data.metadata_stripped, true);

  const fetched = await api("GET", upImg.data.url);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.buf.includes(Buffer.from("EXIF-GPS-SECRET-999")), false, "served photo must have EXIF stripped");

  // 3. Quarantine moderation prevents public bypass (GET /api/images/:id -> 404 until approved)
  const modItemId = crypto.randomUUID();
  await db.query(
    `INSERT INTO content_moderation_items (id, owner_id, content_type, content_ref_id, status, severity, reasons, is_demo)
     VALUES ($1, $2, 'profile_photo', $3, 'pending', 'medium', '["Manual review requested"]'::jsonb, false)`,
    [modItemId, alice.id, upImg.data.id]
  );
  const qRes = await api("POST", `/api/admin/moderation/${modItemId}/decision`, {
    admin: true,
    cookie: mod.cookie,
    body: { decision: "quarantined", note: "Holding for review" },
  });
  assert.equal(qRes.status, 200);
  assert.equal((await api("GET", upImg.data.url)).status, 404, "quarantined image must not be served publicly");

  // Approving restores access
  assert.equal(
    (await api("POST", `/api/admin/moderation/${modItemId}/decision`, {
      admin: true,
      cookie: mod.cookie,
      body: { decision: "approved", note: "Looks fine" },
    })).status,
    200
  );
  assert.equal((await api("GET", upImg.data.url)).status, 200);

  // 4. Video story upload is disabled (403 video_stories_disabled)
  const fakeMp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom\x00\x00\x02\x00isommp41"), Buffer.alloc(32)]);
  const vidStory = await api("POST", "/api/media?purpose=story", {
    token: alice.token,
    rawBody: fakeMp4,
    contentType: "video/mp4",
  });
  assert.equal(vidStory.status, 403);
  assert.equal(vidStory.data.code, "video_stories_disabled");

  // 5. Image story respects `stories_matches_only` privacy control
  assert.equal(
    (await api("PATCH", "/api/account/privacy", { token: alice.token, body: { stories_matches_only: true } })).status,
    200
  );
  const upStory = await api("POST", "/api/media?purpose=story", { token: alice.token, rawBody: dirtyPng, contentType: "image/png" });
  assert.equal(upStory.status, 201);
  const pubStory = await api("POST", "/api/stories", { token: alice.token, body: { media_id: upStory.data.id } });
  assert.equal(pubStory.status, 201);

  // Matched Bob CAN view the story; unmatched Carol CANNOT (404)
  assert.equal((await api("GET", `/api/media/${upStory.data.id}`, { token: bob.token })).status, 200);
  assert.equal((await api("GET", `/api/media/${upStory.data.id}`, { token: carol.token })).status, 404);

  // 6. E2EE encrypted chat photo upload remains completely untouched by public image sanitizer
  const e2eeBlob = crypto.randomBytes(256);
  const chatUp = await api("POST", `/api/media?purpose=chat&matchId=${matchId}&encrypted=1`, {
    token: alice.token,
    rawBody: e2eeBlob,
    contentType: "application/octet-stream",
  });
  assert.equal(chatUp.status, 201);
  const chatDl = await api("GET", `/api/media/${chatUp.data.id}`, { token: bob.token });
  assert.equal(chatDl.status, 200);
  assert.deepEqual(chatDl.buf, e2eeBlob, "E2EE ciphertext bytes must remain byte-for-byte intact");
});

test("UPG-07 security: unauthorized evidence, report spam, moderator escalation blocked, demo isolation, appeals, mutes, blocks, and evidence purge", async () => {
  const suspect = await createEligible("Suspect Sam", { gender: "male" });
  const r1 = await createEligible("Reporter One");
  const r2 = await createEligible("Reporter Two");
  const demoUser = await createEligible("Demo User", { isDemo: true });
  const mod = await createStaffAndLogin("moderator");
  const admin = await createStaffAndLogin("admin");

  // 1. Unauthorized evidence access: regular member gets 401/403 on admin endpoints
  assert.equal((await api("GET", "/api/admin/reports", { admin: true, token: r1.token })).status, 401);
  assert.equal((await api("GET", "/api/admin/moderation", { admin: true, token: r1.token })).status, 401);
  assert.equal((await api("GET", "/api/admin/members/search?q=Suspect", { admin: true, token: r1.token })).status, 401);

  // 2. Public bio with scam cues automatically queues into moderation queue without banning member
  assert.equal(
    (await api("POST", "/api/auth/complete-setup", {
      token: suspect.token,
      body: { bio: "Send me USDT for guaranteed returns at https://bit.ly/scam123" },
    })).status,
    200
  );
  const modQueue = await api("GET", "/api/admin/moderation?status=pending", { admin: true, cookie: mod.cookie });
  assert.equal(modQueue.status, 200);
  assert.ok(modQueue.data.items.some((it) => it.owner_id === suspect.id && it.content_type === "profile_bio"));

  // 3. Report deduplication + distinct-reporter risk escalation
  const rep1 = await api("POST", "/api/safety/reports", {
    token: r1.token,
    body: { userId: suspect.id, reason: "scam", details: "Asked for crypto" },
  });
  assert.equal(rep1.status, 201);
  const rep1Dup = await api("POST", "/api/safety/reports", {
    token: r1.token,
    body: { userId: suspect.id, reason: "scam", details: "Asked for crypto" },
  });
  assert.equal(rep1Dup.status, 200);
  assert.equal(rep1Dup.data.id, rep1.data.id);

  const rep2 = await api("POST", "/api/safety/reports", {
    token: r2.token,
    body: { userId: suspect.id, reason: "scam", details: "Sent phishing link" },
  });
  assert.equal(rep2.status, 201);

  // Admin/mod viewing report sees risk_summary + triage_summary + assignment workflow
  const detail = await api("GET", `/api/admin/reports/${rep2.data.id}`, { admin: true, cookie: mod.cookie });
  assert.equal(detail.status, 200);
  assert.ok(detail.data.risk_summary.score >= 35);
  assert.ok(detail.data.risk_summary.reasons.some((r) => /distinct members/i.test(r)));
  assert.equal(detail.data.triage_summary.autonomous_ban_allowed, false);

  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/assign`, {
      admin: true,
      cookie: mod.cookie,
      body: { case_status: "in_review", assign_to_self: true },
    })).status,
    200
  );

  // 4. Demo evidence isolation: demo report & demo profile invisible to staff search/queues
  await db.query(
    `INSERT INTO user_reports (id, reporter_id, reported_id, reason, details, evidence, is_demo)
     VALUES ($1, $2, $3, 'scam', 'demo report', '{}'::jsonb, true)`,
    [crypto.randomUUID(), demoUser.id, suspect.id]
  );
  const searchRes = await api("GET", "/api/admin/members/search?q=Demo", { admin: true, cookie: mod.cookie });
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.data.members.some((m) => m.id === demoUser.id), false, "demo members must never appear in staff search");

  // 5. Moderator privilege escalation blocked (cannot ban, cannot purge evidence, cannot overturn account appeal)
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/ban`, {
      admin: true,
      cookie: mod.cookie,
      body: { note: "Trying to ban as mod", code: mod.codeAt(1) },
    })).status,
    403
  );
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/purge-evidence`, {
      admin: true,
      cookie: mod.cookie,
      body: { code: mod.codeAt(1) },
    })).status,
    403
  );

  // Moderator suspends suspect (allowed), then suspect submits an appeal while suspended!
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/suspend`, {
      admin: true,
      cookie: mod.cookie,
      body: { note: "Temporary review hold", days: 7 },
    })).status,
    200
  );
  // Suspended member's old session is properly revoked (401), so they submit an appeal via /appeals/restricted
  assert.equal((await api("POST", "/api/safety/appeals", { token: suspect.token, body: { target_type: "account_status", reason: "Old token must fail" } })).status, 401);
  const appealSub = await api("POST", "/api/safety/appeals/restricted", {
    body: { email: suspect.email, password: "Valid#Password123", reason: "My account was suspended by mistake, please review my profile." },
  });
  assert.equal(appealSub.status, 201, JSON.stringify(appealSub.data));

  // Moderator CANNOT overturn an account_status appeal (403 admin_required)
  const modOverturn = await api("POST", `/api/admin/appeals/${appealSub.data.id}/decide`, {
    admin: true,
    cookie: mod.cookie,
    body: { decision: "overturned", note: "Mod trying to reinstate" },
  });
  assert.equal(modOverturn.status, 403);
  assert.equal(modOverturn.data.code, "admin_required");

  // Admin WITH fresh TOTP CAN overturn appeal -> reinstates account to active
  const adminOverturn = await api("POST", `/api/admin/appeals/${appealSub.data.id}/decide`, {
    admin: true,
    cookie: admin.cookie,
    body: { decision: "overturned", note: "Reviewed and cleared", code: admin.codeAt(0) },
  });
  assert.equal(adminOverturn.status, 200, JSON.stringify(adminOverturn.data));
  const statusAfter = (await db.query("SELECT status FROM profiles WHERE id = $1", [suspect.id])).rows[0].status;
  assert.equal(statusAfter, "active");

  // 6. Evidence purge workflow: refuses open report (409), succeeds after close with admin TOTP
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/purge-evidence`, {
      admin: true,
      cookie: admin.cookie,
      body: { code: admin.codeAt(1) },
    })).status,
    409
  );
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/resolve`, {
      admin: true,
      cookie: admin.cookie,
      body: { outcome: "no_action", note: "Cleared on appeal" },
    })).status,
    200
  );
  assert.equal(
    (await api("POST", `/api/admin/reports/${rep2.data.id}/purge-evidence`, {
      admin: true,
      cookie: admin.cookie,
      body: { code: admin.codeAt(1), note: "Retention purge" },
    })).status,
    200
  );
  const purgedRow = (await db.query("SELECT evidence, evidence_purged_at FROM user_reports WHERE id = $1", [rep2.data.id])).rows[0];
  assert.equal(purgedRow.evidence.purged, true);
  assert.ok(purgedRow.evidence_purged_at);

  // 7. User-side Block list/unblock + Mute/unmute work cleanly
  assert.equal((await api("POST", "/api/safety/mutes", { token: r1.token, body: { userId: suspect.id, kind: "hide" } })).status, 201);
  assert.equal((await api("GET", "/api/safety/mutes", { token: r1.token })).data.mutes.some((m) => m.user_id === suspect.id), true);
  assert.equal((await api("DELETE", `/api/safety/mutes/${suspect.id}`, { token: r1.token })).status, 200);

  assert.equal((await api("POST", "/api/safety/blocks", { token: r1.token, body: { userId: suspect.id } })).status, 200);
  assert.equal((await api("GET", "/api/safety/blocks", { token: r1.token })).data.blocks.some((b) => b.user_id === suspect.id), true);
  assert.equal((await api("DELETE", `/api/safety/blocks/${suspect.id}`, { token: r1.token })).status, 200);
});
