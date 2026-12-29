// UPG-09: Scoped, time-limited STUN/TURN ICE server configuration generator.
//
// Security rules:
//  - Permanent TURN shared secrets (WEBRTC_TURN_SHARED_SECRET) NEVER leave the backend.
//  - Credentials follow the coturn / RFC 5766 REST ephemeral credential format:
//      username   = "<unix_expiry>:<scoped_user_hash>"
//      credential = base64(HMAC-SHA1(shared_secret, username))
//  - Short TTL (default 300s, bounded 60..3600s).
//  - Supports member-selected `call_relay_only` (`iceTransportPolicy: 'relay'`) so peers can
//    prevent direct IP disclosure when TURN infrastructure is configured.

const crypto = require("node:crypto");

const DEFAULT_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
];

const DEFAULT_TURN_TTL_SECONDS = 300;
const MIN_TURN_TTL_SECONDS = 60;
const MAX_TURN_TTL_SECONDS = 3600;

function parseUrlList(raw, fallback = []) {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  if (trimmed.toLowerCase() === "none") return [];
  return trimmed
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^(stuns?|turns?):[^\s]+$/i.test(u));
}

function generateEphemeralTurnCredentials({ userId, sharedSecret, ttlSeconds = DEFAULT_TURN_TTL_SECONDS, nowMs = Date.now() }) {
  if (!sharedSecret || typeof sharedSecret !== "string" || sharedSecret.length < 8) {
    return null;
  }
  const boundedTtl = Math.max(
    MIN_TURN_TTL_SECONDS,
    Math.min(MAX_TURN_TTL_SECONDS, Number(ttlSeconds) || DEFAULT_TURN_TTL_SECONDS)
  );
  const expiryUnix = Math.floor(nowMs / 1000) + boundedTtl;
  // Pseudonymous user scope: avoids putting raw user IDs or emails into TURN server logs
  const userHash = crypto
    .createHmac("sha256", sharedSecret)
    .update(String(userId || "anon"))
    .digest("hex")
    .slice(0, 16);
  const username = `${expiryUnix}:${userHash}`;
  const credential = crypto.createHmac("sha1", sharedSecret).update(username).digest("base64");
  return {
    username,
    credential,
    ttlSeconds: boundedTtl,
    expiresAt: new Date(expiryUnix * 1000).toISOString(),
  };
}

function buildIceConfig(userId, { relayOnly = false, env = process.env, nowMs = Date.now() } = {}) {
  const stunUrls = parseUrlList(env.WEBRTC_STUN_URLS, DEFAULT_STUN_URLS);
  const turnUrls = parseUrlList(env.WEBRTC_TURN_URLS, []);
  const sharedSecret = env.WEBRTC_TURN_SHARED_SECRET || "";
  const ttlSeconds = parseInt(env.WEBRTC_TURN_TTL_SECONDS, 10) || DEFAULT_TURN_TTL_SECONDS;

  const iceServers = [];
  if (stunUrls.length > 0 && !relayOnly) {
    iceServers.push({ urls: stunUrls });
  }

  let turnConfigured = false;
  let expiresAt = null;
  let appliedTtl = null;

  if (turnUrls.length > 0 && sharedSecret.length >= 8) {
    const creds = generateEphemeralTurnCredentials({ userId, sharedSecret, ttlSeconds, nowMs });
    if (creds) {
      iceServers.push({
        urls: turnUrls,
        username: creds.username,
        credential: creds.credential,
        credentialType: "password",
      });
      turnConfigured = true;
      expiresAt = creds.expiresAt;
      appliedTtl = creds.ttlSeconds;
    }
  }

  const relayOnlyUnavailable = Boolean(relayOnly && !turnConfigured);

  return {
    iceServers,
    iceTransportPolicy: relayOnly && turnConfigured ? "relay" : "all",
    turnConfigured,
    relayOnlyRequested: Boolean(relayOnly),
    relayOnlyUnavailable,
    ttlSeconds: appliedTtl,
    expiresAt,
  };
}

module.exports = {
  DEFAULT_STUN_URLS,
  DEFAULT_TURN_TTL_SECONDS,
  parseUrlList,
  generateEphemeralTurnCredentials,
  buildIceConfig,
};
