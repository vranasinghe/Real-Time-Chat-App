// Pure database-free unit tests for UPG-09 WebRTC call state machine,
// ephemeral TURN credential generation, and signaling payload validation.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const sm = require("../calls/stateMachine");
const ice = require("../calls/iceConfig");
const sig = require("../calls/signaling");

test("call state machine enforces all 10 states, valid transitions, role rules, and immutable terminal states", () => {
  assert.equal(sm.CALL_STATES.length, 10);

  // Legal happy path
  assert.equal(sm.validateTransition("CREATED", "RINGING", "caller").ok, true);
  assert.equal(sm.validateTransition("RINGING", "ACCEPTED", "callee").ok, true);
  assert.equal(sm.validateTransition("ACCEPTED", "CONNECTING", "caller").ok, true);
  assert.equal(sm.validateTransition("CONNECTING", "CONNECTED", "callee").ok, true);
  assert.equal(sm.validateTransition("CONNECTED", "ENDED", "caller").ok, true);

  // Role violations
  assert.equal(sm.validateTransition("RINGING", "ACCEPTED", "caller").ok, false, "caller cannot accept own call");
  assert.equal(sm.validateTransition("RINGING", "DECLINED", "caller").ok, false, "caller cannot decline own call");
  assert.equal(sm.validateTransition("RINGING", "CANCELLED", "callee").ok, false, "callee cannot cancel caller's ring");
  assert.equal(sm.validateTransition("RINGING", "MISSED", "caller").ok, false, "client cannot forge MISSED");
  assert.equal(sm.validateTransition("RINGING", "MISSED", "system").ok, true);

  // Illegal skips and terminal immutability
  assert.equal(sm.validateTransition("RINGING", "CONNECTED", "callee").ok, false);
  for (const terminal of sm.TERMINAL_CALL_STATES) {
    for (const target of sm.CALL_STATES) {
      assert.equal(sm.validateTransition(terminal, target, "system").ok, false, `${terminal} -> ${target} must be blocked`);
    }
  }

  // Verified duration only computed when connected_at is present
  assert.equal(sm.computeVerifiedDurationSeconds(null, new Date()), null);
  const t0 = new Date("2026-12-29T00:00:00.000Z");
  const t1 = new Date("2026-12-29T00:01:25.000Z");
  assert.equal(sm.computeVerifiedDurationSeconds(t0, t1), 85);
});

test("ephemeral TURN credentials use scoped HMAC-SHA1 with bounded TTL and never expose shared secret", () => {
  const secret = "super-secret-turn-hmac-key-never-ship-to-client";
  const nowMs = Date.parse("2026-12-29T00:00:00.000Z");
  const cfg = ice.buildIceConfig("user-42", {
    relayOnly: true,
    nowMs,
    env: {
      WEBRTC_STUN_URLS: "stun:stun.example.test:3478",
      WEBRTC_TURN_URLS: "turns:turn.example.test:5349?transport=tcp,turn:turn.example.test:3478?transport=udp",
      WEBRTC_TURN_SHARED_SECRET: secret,
      WEBRTC_TURN_TTL_SECONDS: "600",
    },
  });

  assert.equal(cfg.turnConfigured, true);
  assert.equal(cfg.iceTransportPolicy, "relay");
  assert.equal(cfg.relayOnlyUnavailable, false);
  assert.equal(cfg.ttlSeconds, 600);
  assert.equal(JSON.stringify(cfg).includes(secret), false, "permanent TURN secret must never appear in response");
  assert.equal(JSON.stringify(cfg).includes("user-42"), false, "raw userId must not leak into TURN username");
  assert.equal(cfg.iceServers.length, 1, "relay-only omits direct STUN servers");

  const turnEntry = cfg.iceServers[0];
  const expectedCred = crypto.createHmac("sha1", secret).update(turnEntry.username).digest("base64");
  assert.equal(turnEntry.credential, expectedCred);
  assert.ok(turnEntry.username.startsWith(`${Math.floor(nowMs / 1000) + 600}:`));

  // When relayOnly is requested but no TURN is configured, report honestly
  const noTurn = ice.buildIceConfig("user-42", {
    relayOnly: true,
    env: { WEBRTC_STUN_URLS: "stun:stun.example.test:3478" },
  });
  assert.equal(noTurn.turnConfigured, false);
  assert.equal(noTurn.relayOnlyUnavailable, true);
  assert.equal(noTurn.iceTransportPolicy, "all");
});

test("signaling validators reject malformed SDP/ICE payloads and enforce rate limits", () => {
  assert.equal(sig.validateSdp("offer", { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" }), null);
  assert.ok(sig.validateSdp("offer", { type: "answer", sdp: "v=0\r\n" }));
  assert.ok(sig.validateSdp("offer", { type: "offer", sdp: "not-sdp-content" }));
  assert.ok(sig.validateSdp("offer", { type: "offer", sdp: "v=0\r\n" + "a".repeat(70000) }));

  assert.equal(sig.validateIceCandidate({ candidate: "candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host", sdpMid: "0", sdpMLineIndex: 0 }), null);
  assert.ok(sig.validateIceCandidate({ candidate: "x".repeat(5000) }));
  assert.ok(sig.validateIceCandidate({ candidate: "candidate:1", sdpMLineIndex: -1 }));

  sig.resetSignalRateLimits();
  let allowed = 0;
  for (let i = 0; i < 200; i++) {
    if (sig.allowSignal("rate-test-user", 1000)) allowed += 1;
  }
  assert.ok(allowed > 0 && allowed < 200, "signaling rate limiter must cap floods per window");
  sig.resetSignalRateLimits();
});
