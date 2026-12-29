// Pure database-free unit tests for UPG-08 notification privacy, deep links,
// preferences, exponential backoff, and ExpoPushProvider HTTP behavior.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const svc = require("../notifications/service");
const push = require("../notifications/pushProviders");
const worker = require("../notifications/outboxWorker");

test("buildSafeNotificationContent produces E2EE-safe generic text across all 8 types and sanitizes deep links", () => {
  for (const type of svc.NOTIFICATION_TYPES) {
    const out = svc.buildSafeNotificationContent({
      type,
      actorName: "Maya",
      deepLink: "/chat-thread?matchId=match_123",
    });
    assert.ok(out.title.length > 0, type);
    assert.ok(out.body.length > 0, type);
    assert.ok(out.deep_link.startsWith("/"), type);
  }

  // External / javascript / path-traversal links fall back safely to /notifications
  assert.equal(svc.sanitizeDeepLink("https://evil.example/phish"), "/notifications");
  assert.equal(svc.sanitizeDeepLink("javascript:alert(1)"), "/notifications");
  assert.equal(svc.sanitizeDeepLink("/admin/reports"), "/notifications");
  assert.equal(svc.sanitizeDeepLink("/chat-thread?matchId=match_abc-123"), "/chat-thread?matchId=match_abc-123");
});

test("notification preferences enforce quiet mode while never silencing security or moderation alerts", () => {
  const quiet = { ...svc.DEFAULT_PREFS, quiet_mode: true };
  assert.equal(svc.shouldEnqueuePushForPrefs("new_message", quiet), false);
  assert.equal(svc.shouldEnqueuePushForPrefs("new_like", quiet), false);
  assert.equal(svc.shouldEnqueuePushForPrefs("security_alert", quiet), true);
  assert.equal(svc.shouldEnqueuePushForPrefs("moderation_update", quiet), true);

  assert.equal(svc.validatePreferencesPatch({ unknown_flag: true }).error !== undefined, true);
  assert.equal(svc.validatePreferencesPatch({ quiet_mode: "yes" }).error !== undefined, true);
  assert.deepEqual(svc.validatePreferencesPatch({ quiet_mode: true, new_like: false }).patch, {
    quiet_mode: true,
    new_like: false,
  });
});

test("computeBackoffMs applies bounded exponential backoff", () => {
  assert.equal(worker.computeBackoffMs(1), 5000);
  assert.equal(worker.computeBackoffMs(2), 10000);
  assert.equal(worker.computeBackoffMs(3), 20000);
  assert.equal(worker.computeBackoffMs(20), worker.MAX_BACKOFF_MS);
});

test("ExpoPushProvider skips when unconfigured and handles ok, DeviceNotRegistered, and 503 retryable responses", async () => {
  const disabled = new push.ExpoPushProvider({ enabled: false });
  const skip = await disabled.send({ device: { push_token: "ExponentPushToken[abc]" }, payload: { title: "t", body: "b", deep_link: "/notifications", type: "new_message" } });
  assert.equal(skip.status, "skipped");

  let mode = "ok";
  const mock = http.createServer((_req, res) => {
    if (mode === "ok") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { status: "ok", id: "receipt-123" } }));
    } else if (mode === "unregistered") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { status: "error", message: "Not registered", details: { error: "DeviceNotRegistered" } } }));
    } else {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "busy" }));
    }
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  try {
    const provider = new push.ExpoPushProvider({
      enabled: true,
      endpoint: `http://127.0.0.1:${mock.address().port}/push`,
    });
    const device = { push_token: "ExponentPushToken[test-token-1]" };
    const payload = { notification_id: "n1", type: "new_message", title: "New message", body: "Sent you an encrypted message", deep_link: "/chat-thread?matchId=m1" };

    const r1 = await provider.send({ device, payload });
    assert.equal(r1.status, "sent");
    assert.equal(r1.receiptId, "receipt-123");

    mode = "unregistered";
    const r2 = await provider.send({ device, payload });
    assert.equal(r2.status, "invalid_token");

    mode = "503";
    const r3 = await provider.send({ device, payload });
    assert.equal(r3.status, "retryable_error");
  } finally {
    mock.close();
  }
});
