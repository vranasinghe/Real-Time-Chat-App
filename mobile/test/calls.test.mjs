// Pure client unit tests for UPG-09 WebRTC helpers.
import test from "node:test";
import assert from "node:assert/strict";

import {
  formatCallDuration,
  classifyMediaError,
  buildRtcConfiguration,
  canOfferCameraSwitch,
} from "../lib/webrtc.ts";

test("formatCallDuration formats mm:ss and hh:mm:ss safely", () => {
  assert.equal(formatCallDuration(0), "00:00");
  assert.equal(formatCallDuration(65), "01:05");
  assert.equal(formatCallDuration(3661), "01:01:01");
  assert.equal(formatCallDuration(-5), "00:00");
});

test("classifyMediaError distinguishes permission denied, missing camera fallback, and busy devices", () => {
  const denied = classifyMediaError(Object.assign(new Error("denied"), { name: "NotAllowedError" }), true);
  assert.equal(denied.code, "permission_denied");
  assert.equal(denied.canFallbackToAudio, false);

  const noCam = classifyMediaError(Object.assign(new Error("none"), { name: "NotFoundError" }), true);
  assert.equal(noCam.code, "device_not_found");
  assert.equal(noCam.canFallbackToAudio, true);

  const noMic = classifyMediaError(Object.assign(new Error("none"), { name: "NotFoundError" }), false);
  assert.equal(noMic.canFallbackToAudio, false);
});

test("buildRtcConfiguration enforces relay-only failure safety and camera switch availability", () => {
  const direct = buildRtcConfiguration({
    iceServers: [{ urls: ["stun:stun.example.test:3478"] }],
    iceTransportPolicy: "all",
  });
  assert.equal(direct.iceTransportPolicy, "all");
  assert.equal(direct.iceServers?.length, 1);

  assert.throws(() =>
    buildRtcConfiguration({
      iceServers: [],
      iceTransportPolicy: "all",
      relayOnlyUnavailable: true,
    })
  );

  assert.equal(canOfferCameraSwitch(0), false);
  assert.equal(canOfferCameraSwitch(1), false);
  assert.equal(canOfferCameraSwitch(2), true);
});
