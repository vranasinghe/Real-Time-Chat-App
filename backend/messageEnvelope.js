// The server's view of an encrypted message. It can read which public keys were used, and it can open ONE
// message when a member reports it and sends that message's key. It never has what it needs to open the rest.
//
// The format is written by mobile/lib/e2ee/core.ts and described in
// docs/superpowers/specs/2026-12-28-end-to-end-encryption-design.md. Both sides are tested against
// test/fixtures/e2ee-vectors.json: change neither without the other.

const { createDecipheriv, hkdfSync, timingSafeEqual } = require("node:crypto");

const VERSION = 1;
const HEADER_BYTES = 1 + 32 + 32 + 32; // version, sender key, recipient key, random
const COMMIT_BYTES = 32;
const TAG_BYTES = 16;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;

/** Longest envelope for `characters` of text: 3 bytes each at most in UTF-8, then base64. */
const maxEnvelopeLength = (characters) => Math.ceil(((HEADER_BYTES + COMMIT_BYTES + TAG_BYTES + characters * 3) * 4) / 3);

/** The two public keys an envelope names, or null if it is not an envelope. */
function envelopeKeys(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64url");
  if (bytes[0] !== VERSION || bytes.length <= HEADER_BYTES + COMMIT_BYTES + TAG_BYTES) return null;
  return { senderKey: bytes.toString("base64url", 1, 33), recipientKey: bytes.toString("base64url", 33, 65) };
}

const messageContext = (message) =>
  JSON.stringify(["dateza-message", message.match_id, message.sender_id, message.kind, message.client_id]);
const messageEditContext = (message, editVersion) =>
  JSON.stringify(["dateza-message-edit", message.match_id, message.sender_id, message.kind, message.client_id, editVersion]);
const messageContextFor = (message) =>
  Number.isInteger(message.edit_version) && message.edit_version > 0
    ? messageEditContext(message, message.edit_version)
    : messageContext(message);
const noteContext = (senderId, recipientId) => JSON.stringify(["dateza-note", senderId, recipientId]);

/** Opens one envelope with the key a member revealed. Returns null if the key is not the one it was locked with. */
function openWithMessageKey(text, messageKey, context) {
  if (!envelopeKeys(text) || typeof messageKey !== "string" || !PUBLIC_KEY.test(messageKey)) return null;
  const sealed = Buffer.from(text, "base64url").subarray(HEADER_BYTES);
  const derived = Buffer.from(hkdfSync("sha256", Buffer.from(messageKey, "base64url"), "", "dateza-e2ee-v1 seal", 32 + 12 + COMMIT_BYTES));
  if (!timingSafeEqual(derived.subarray(44), sealed.subarray(0, COMMIT_BYTES))) return null;
  try {
    const decipher = createDecipheriv("chacha20-poly1305", derived.subarray(0, 32), derived.subarray(32, 44), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(COMMIT_BYTES, -TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

module.exports = { PUBLIC_KEY, envelopeKeys, maxEnvelopeLength, messageContext, messageEditContext, messageContextFor, noteContext, openWithMessageKey };
