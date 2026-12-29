// Pure client unit tests for UPG-08 notification deep-link routing & safety validation.
import test from "node:test";
import assert from "node:assert/strict";

import { parseNotificationDeepLink } from "../lib/notificationLinks.ts";

test("parseNotificationDeepLink resolves authorized internal chat, likes, and security deep links", () => {
  assert.deepEqual(
    parseNotificationDeepLink("/chat-thread?matchId=match_abc-123", "new_message"),
    { pathname: "/chat-thread", params: { matchId: "match_abc-123" } }
  );
  assert.deepEqual(parseNotificationDeepLink("/(tabs)/likes", "new_like"), { pathname: "/(tabs)/likes" });
  assert.deepEqual(parseNotificationDeepLink("/profile/privacy-account", "security_alert"), {
    pathname: "/profile/privacy-account",
  });
});

test("parseNotificationDeepLink rejects external or malformed deep links safely to fallback routes", () => {
  assert.deepEqual(parseNotificationDeepLink("https://evil.example/steal"), { pathname: "/notifications" });
  assert.deepEqual(parseNotificationDeepLink("/chat-thread?matchId=../../evil"), { pathname: "/(tabs)/chat" });
  assert.deepEqual(parseNotificationDeepLink(null, "moderation_update"), { pathname: "/profile/privacy-account" });
  assert.deepEqual(parseNotificationDeepLink(null, "new_match", { match_id: "match_42" }), {
    pathname: "/chat-thread",
    params: { matchId: "match_42" },
  });
});
