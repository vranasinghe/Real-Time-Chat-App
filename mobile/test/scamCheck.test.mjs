// Pure client unit tests for UPG-07 on-device suspicious link & scam detection.
import test from "node:test";
import assert from "node:assert/strict";

import { detectSuspiciousMessage } from "../lib/scamCheck.ts";

test("detectSuspiciousMessage flags shortened links, raw IP URLs, OTP/crypto lures, and Sinhala/Tamil/Singlish scam cues locally", () => {
  assert.equal(detectSuspiciousMessage("Check out https://bit.ly/xyz123").suspicious, true);
  assert.equal(detectSuspiciousMessage("Visit http://198.51.100.12/login").severity, "high");
  assert.equal(detectSuspiciousMessage("Send me the 6-digit code now").severity, "high");
  assert.equal(detectSuspiciousMessage("Invest in crypto trading for guaranteed returns").severity, "high");
  assert.equal(detectSuspiciousMessage("machan salli ewanna ikmanata").suspicious, true);
});

test("detectSuspiciousMessage returns clean for ordinary multilingual messages and empty input", () => {
  assert.equal(detectSuspiciousMessage("Hey! Want to grab coffee this Saturday?").suspicious, false);
  assert.equal(detectSuspiciousMessage("ආයුබෝවන්, කොහොමද?").suspicious, false);
  assert.equal(detectSuspiciousMessage("வணக்கம், நலமா?").suspicious, false);
  assert.equal(detectSuspiciousMessage(null).suspicious, false);
});
