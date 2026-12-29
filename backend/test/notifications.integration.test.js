// UPG-08 integration tests: persistent notifications, E2EE push privacy, transactional outbox,
// deduplication, multi-device fan-out, invalid-token removal, retry/backoff/dead-letter,
// worker crash recovery, logout cleanup, stale credentials, blocked users, unauthorized access,
// pagination, and standalone worker job execution.
// Runs strictly against a local throwaway PostgreSQL database (TEST_DATABASE_URL).

const url = process.env.TEST_DATABASE_URL;
const test = require("node:test");

if (!url) {
  test("UPG-08 notification integration tests need TEST_DATABASE_URL", { skip: true }, () => {});
  return;
}
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname)) {
  throw new Error("Refusing to run UPG-08 integration tests against a non-local database");
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = "notif-test-secret-notif-test-secret-12345";
process.env.CORS_ORIGIN = "https://app.example.test";
process.env.NODE_ENV = "test";
process.env.API_RATE_LIMIT = "100000";
process.env.AUTH_RATE_LIMIT = "100000";
process.env.REGISTER_RATE_LIMIT = "100000";
process.env.PUSH_DEVICE_RATE_LIMIT = "100000";
delete process.env.RENDER;
delete process.env.RESEND_API_KEY;

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { server, io } = require("../index");
const db = require("../db");
const { POLICY_VERSIONS } = require("../policies");
const { enqueueNotification } = require("../notifications/service");
const { setPushProviders, resetPushProviders } = require("../notifications/pushProviders");
const { processOutboxBatch } = require("../notifications/outboxWorker");
const { runSingleWorkerCycle } = require("../worker");

let base;

test.before(async () => {
  await db.initDb();
  // Isolate from pending outbox rows created by earlier integration suites sharing this throwaway DB.
  await db.query(
    "UPDATE notification_outbox SET status = 'skipped', last_error = 'prior_suite_cleanup' WHERE status IN ('pending', 'processing')"
  );
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  resetPushProviders();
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
  try { data = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, data };
}

async function createEligible(name, { gender = "female", lookingFor = "everyone" } = {}) {
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@example.test`;
  const reg = await api("POST", "/api/auth/register", {
    body: { email, password: "Valid#Password123", name, birthdate: "1996-05-15", accepted_policies: POLICY_VERSIONS },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const { token, user } = reg.data;
  await db.query(
    `UPDATE profiles
     SET gender = $2, looking_for = $3, city = 'Colombo', bio = 'Notif tester',
         interests = ARRAY['Music'], languages = ARRAY['en'],
         relationship_intention = 'long_term', photos = ARRAY['/public/profiles/ivy.png'],
         email_verified_at = NOW(), profile_completed_at = NOW()
     WHERE id = $1`,
    [user.id, gender, lookingFor]
  );
  return { id: user.id, email, token };
}

test("UPG-08 notifications persist transactionally, protect E2EE privacy, deduplicate, paginate, enforce auth & blocks, and support multi-device push + retry + dead-letter + crash recovery", async () => {
  const alice = await createEligible("Notif Alice", { gender: "female", lookingFor: "male" });
  const bob = await createEligible("Notif Bob", { gender: "male", lookingFor: "female" });
  const carol = await createEligible("Notif Carol", { gender: "female", lookingFor: "male" });

  // 1. Multi-device registration + token refresh idempotency
  const dev1 = await api("POST", "/api/notifications/devices", {
    token: bob.token,
    body: { platform: "ios", provider: "expo", push_token: "ExponentPushToken[bob-ios-device-1]", device_label: "Bob iPhone" },
  });
  assert.equal(dev1.status, 201);
  const dev2 = await api("POST", "/api/notifications/devices", {
    token: bob.token,
    body: { platform: "android", provider: "expo", push_token: "ExponentPushToken[bob-android-stale]", device_label: "Bob Old Android" },
  });
  assert.equal(dev2.status, 201);
  // Refreshing same token updates last_seen_at without creating duplicate device row
  const dev1Refresh = await api("POST", "/api/notifications/devices", {
    token: bob.token,
    body: { platform: "ios", provider: "expo", push_token: "ExponentPushToken[bob-ios-device-1]", device_label: "Bob iPhone 16" },
  });
  assert.equal(dev1Refresh.status, 201);
  assert.equal(dev1Refresh.data.device.id, dev1.data.device.id);
  // Web rejects expo provider
  assert.equal(
    (await api("POST", "/api/notifications/devices", {
      token: bob.token,
      body: { platform: "web", provider: "expo", push_token: "ExponentPushToken[bad-web]" },
    })).status,
    400
  );

  // 2. Like -> Mutual Match -> Message create persistent notifications with ZERO plaintext message leak!
  assert.equal((await api("POST", "/api/swipes", { token: alice.token, body: { swipee_id: bob.id, direction: "like" } })).status, 200);
  const matchRes = await api("POST", "/api/swipes", { token: bob.token, body: { swipee_id: alice.id, direction: "like" } });
  const matchId = matchRes.data.activeMatch.match.id;

  const secretBody = "TOP_SECRET_PRIVATE_MESSAGE_987654";
  const msgRes = await api("POST", `/api/matches/${matchId}/messages`, {
    token: alice.token,
    body: { body: secretBody, kind: "text", client_id: crypto.randomUUID() },
  });
  assert.equal(msgRes.status, 201);

  const bobNotifs = await api("GET", "/api/notifications?limit=2", { token: bob.token });
  assert.equal(bobNotifs.status, 200);
  assert.equal(bobNotifs.data.notifications.length, 2);
  assert.ok(bobNotifs.data.unread_count >= 3, "Bob should have like + match + message notifications");
  assert.equal(bobNotifs.data.has_more, true);
  assert.ok(bobNotifs.data.next_cursor);

  // Pagination fetches remaining page
  const page2 = await api("GET", `/api/notifications?limit=2&before=${encodeURIComponent(bobNotifs.data.next_cursor)}`, { token: bob.token });
  assert.equal(page2.status, 200);
  assert.ok(page2.data.notifications.length >= 1);

  // E2EE privacy check: secret message body NEVER stored in notifications OR notification_outbox
  const allBobDb = await db.query("SELECT title, body, metadata FROM notifications WHERE user_id = $1", [bob.id]);
  const allOutboxDb = await db.query("SELECT payload FROM notification_outbox WHERE user_id = $1", [bob.id]);
  assert.equal(JSON.stringify(allBobDb.rows).includes(secretBody), false, "message plaintext must never appear in notifications");
  assert.equal(JSON.stringify(allOutboxDb.rows).includes(secretBody), false, "message plaintext must never appear in push outbox");

  // 3. Unauthorized notification read rejected (Carol cannot mark Bob's notification read)
  const bobNotifId = bobNotifs.data.notifications[0].id;
  assert.equal((await api("POST", `/api/notifications/${bobNotifId}/read`, { token: carol.token })).status, 404);
  assert.equal((await api("POST", `/api/notifications/${bobNotifId}/read`, { token: bob.token })).status, 200);
  assert.equal((await api("POST", "/api/notifications/read-all", { token: bob.token })).status, 200);
  assert.equal((await api("GET", "/api/notifications", { token: bob.token })).data.unread_count, 0);

  // 4. Duplicate event deduplication (same dedupe_key -> zero duplicate rows)
  const dupKey = `test-dedupe:${crypto.randomUUID()}`;
  const first = await enqueueNotification(db.query, { userId: bob.id, type: "new_message", actorId: alice.id, deepLink: `/chat-thread?matchId=${matchId}`, dedupeKey: dupKey });
  const second = await enqueueNotification(db.query, { userId: bob.id, type: "new_message", actorId: alice.id, deepLink: `/chat-thread?matchId=${matchId}`, dedupeKey: dupKey });
  assert.ok(first);
  assert.equal(second, null, "duplicate dedupe_key must not create a second notification");

  // 5. Multi-device delivery + invalid token pruning via mock Expo provider
  setPushProviders({
    expo: {
      name: "expo",
      enabled: true,
      async send({ device }) {
        if (device.push_token.includes("stale")) {
          return { status: "invalid_token", errorCode: "DeviceNotRegistered", errorMessage: "Stale device" };
        }
        return { status: "sent", receiptId: `rcpt-${device.id.slice(0, 8)}` };
      },
    },
  });
  const batch1 = await processOutboxBatch("test-worker-1");
  assert.ok(batch1.delivered >= 1);

  // Stale Android device should now be automatically disabled; iOS device stays active
  const activeDevs = await api("GET", "/api/notifications/devices", { token: bob.token });
  assert.equal(activeDevs.data.devices.length, 1);
  assert.equal(activeDevs.data.devices[0].id, dev1.data.device.id);

  // Traceable delivery attempts recorded across Bob's batch (iOS sent + stale Android pruned once)
  const attempts = await db.query(
    `SELECT a.status, a.device_id
     FROM notification_delivery_attempts a
     JOIN notifications n ON n.id = a.notification_id
     WHERE n.user_id = $1`,
    [bob.id]
  );
  assert.ok(attempts.rows.some((r) => r.status === "sent" && r.device_id === dev1.data.device.id));
  assert.equal(
    attempts.rows.filter((r) => r.status === "invalid_token" && r.device_id === dev2.data.device.id).length,
    1,
    "stale device must be disabled after its first invalid_token response and not retried on later notifications"
  );

  // 6. Retry with exponential backoff -> dead-letter after max_attempts
  const failNotif = await enqueueNotification(db.query, {
    userId: bob.id,
    type: "security_alert",
    deepLink: "/profile/privacy-account",
    dedupeKey: `fail-test:${crypto.randomUUID()}`,
  });
  await db.query("UPDATE notification_outbox SET max_attempts = 2 WHERE notification_id = $1", [failNotif.id]);
  setPushProviders({
    expo: {
      name: "expo",
      enabled: true,
      async send() {
        return { status: "retryable_error", errorCode: "http_503", errorMessage: "Downstream outage" };
      },
    },
  });
  const retryRun1 = await processOutboxBatch("test-worker-fail");
  assert.equal(retryRun1.retry_scheduled, 1);
  // Fast-forward next_attempt_at so 2nd attempt runs immediately and transitions to dead_letter
  await db.query("UPDATE notification_outbox SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE notification_id = $1", [failNotif.id]);
  const retryRun2 = await processOutboxBatch("test-worker-fail");
  assert.equal(retryRun2.dead_letter, 1);
  const deadRow = (await db.query("SELECT status, attempts FROM notification_outbox WHERE notification_id = $1", [failNotif.id])).rows[0];
  assert.equal(deadRow.status, "dead_letter");
  assert.equal(deadRow.attempts, 2);

  // 7. Worker restart / crash recovery (stale 'processing' lock reclaimed by new worker)
  const recoverNotif = await enqueueNotification(db.query, {
    userId: bob.id,
    type: "security_alert",
    deepLink: "/profile/privacy-account",
    dedupeKey: `recover-test:${crypto.randomUUID()}`,
  });
  await db.query(
    "UPDATE notification_outbox SET status = 'processing', locked_by = 'crashed-worker', locked_at = NOW() - INTERVAL '10 minutes' WHERE notification_id = $1",
    [recoverNotif.id]
  );
  setPushProviders({
    expo: { name: "expo", enabled: true, async send() { return { status: "sent", receiptId: "rcpt-recovered" }; } },
  });
  const recovered = await processOutboxBatch("new-worker-after-restart", { staleLockSeconds: 60 });
  assert.equal(recovered.delivered, 1);

  // 8. Blocking hides actor's notifications AND skips pending outbox items from blocked actor
  const preBlockNotif = await enqueueNotification(db.query, {
    userId: bob.id,
    type: "new_message",
    actorId: alice.id,
    deepLink: `/chat-thread?matchId=${matchId}`,
    dedupeKey: `preblock:${crypto.randomUUID()}`,
  });
  assert.equal((await api("POST", "/api/safety/blocks", { token: bob.token, body: { userId: alice.id } })).status, 200);
  const afterBlockList = await api("GET", "/api/notifications", { token: bob.token });
  assert.equal(afterBlockList.data.notifications.some((n) => n.actor_id === alice.id), false, "blocked actor notifications must be hidden");
  await processOutboxBatch("test-worker-block");
  const blockedOutbox = (await db.query("SELECT status, last_error FROM notification_outbox WHERE notification_id = $1", [preBlockNotif.id])).rows[0];
  assert.equal(blockedOutbox.status, "skipped");
  assert.equal(blockedOutbox.last_error, "actor_blocked");

  // 9. Logout-all disables all push devices & rejects stale token (401)
  assert.equal((await api("POST", "/api/auth/logout-all", { token: bob.token })).status, 200);
  assert.equal((await api("GET", "/api/notifications", { token: bob.token })).status, 401, "stale token must be rejected after logout-all");
  const bobActiveDevs = await db.query("SELECT id FROM push_devices WHERE user_id = $1 AND disabled_at IS NULL", [bob.id]);
  assert.equal(bobActiveDevs.rowCount, 0, "all push devices must be disabled on logout-all");

  // 10. Standalone durable background worker cycle executes and logs all 4 job categories
  const cycle = await runSingleWorkerCycle("standalone-test-worker");
  assert.equal(cycle.outbox.ok, true);
  assert.equal(cycle.mediaCleanup.ok, true);
  assert.equal(cycle.demoCleanup.ok, true);
  assert.equal(cycle.retention.ok, true);
  const runs = await db.query("SELECT job_name, status FROM background_job_runs WHERE worker_id = 'standalone-test-worker'");
  assert.equal(runs.rowCount, 4);
  assert.ok(runs.rows.every((r) => r.status === "ok"));
});
