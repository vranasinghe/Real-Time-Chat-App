// End-to-end encryption: the cryptography only. No storage, network or React, so it can be tested in Node.
// The format is described in docs/superpowers/specs/2026-12-28-end-to-end-encryption-design.md.
//
// backend/messageEnvelope.js reads the same format when a member reports a message. Both sides are checked
// against backend/test/fixtures/e2ee-vectors.json: change neither without the other.

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

/** Must return cryptographically secure bytes. Passed in because Node, web and React Native get them differently. */
export type RandomBytes = (length: number) => Uint8Array;

const VERSION = 1;
const KEY_BYTES = 32;
const SALT_BYTES = 32;
const COMMIT_BYTES = 32;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + KEY_BYTES * 2 + SALT_BYTES;

const encoder = new TextEncoder();
const utf8 = (text: string) => encoder.encode(text);
const fromUtf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // In pieces: one call with millions of arguments overflows the stack.
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Not base64url");
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

// ---- Keys ---------------------------------------------------------------------------

export const newPrivateKey = (random: RandomBytes) => toBase64Url(random(KEY_BYTES));
export const publicKeyOf = (privateKey: string) => toBase64Url(x25519.getPublicKey(fromBase64Url(privateKey)));

/** The secret both people reach on their own: my private key with their public key, or the other way round. */
export function conversationKey(privateKey: string, theirPublicKey: string): Uint8Array {
  const shared = x25519.getSharedSecret(fromBase64Url(privateKey), fromBase64Url(theirPublicKey));
  const publicKeys = [publicKeyOf(privateKey), theirPublicKey].sort().join("|");
  return hkdf(sha256, shared, undefined, utf8(`dateza-e2ee-v1 conversation|${publicKeys}`), KEY_BYTES);
}

const messageKeyFrom = (conversation: Uint8Array, salt: Uint8Array) =>
  hkdf(sha256, conversation, salt, utf8("dateza-e2ee-v1 message"), KEY_BYTES);

// ---- Locking with a key that is used only once ----------------------------------------

function expand(key: Uint8Array) {
  const bytes = hkdf(sha256, key, undefined, utf8("dateza-e2ee-v1 seal"), KEY_BYTES + 12 + COMMIT_BYTES);
  return {
    cipherKey: bytes.subarray(0, KEY_BYTES),
    nonce: bytes.subarray(KEY_BYTES, KEY_BYTES + 12),
    // Ties the ciphertext to this one key, so nobody can report a different key that opens it to other text.
    commitment: bytes.subarray(KEY_BYTES + 12),
  };
}

/** Never lock two different things with the same key: the nonce comes from the key. */
export function sealWithKey(key: Uint8Array, plain: Uint8Array, context: string): Uint8Array {
  const { cipherKey, nonce, commitment } = expand(key);
  return concat(commitment, chacha20poly1305(cipherKey, nonce, utf8(context)).encrypt(plain));
}

/** Throws if the key is wrong or anything was changed. */
export function openWithKey(key: Uint8Array, sealed: Uint8Array, context: string): Uint8Array {
  const { cipherKey, nonce, commitment } = expand(key);
  if (!sameBytes(commitment, sealed.subarray(0, COMMIT_BYTES))) throw new Error("Wrong key");
  return chacha20poly1305(cipherKey, nonce, utf8(context)).decrypt(sealed.subarray(COMMIT_BYTES));
}

// ---- Messages -------------------------------------------------------------------------

/** What a message is bound to. The server cannot change any of it without the message failing to open. */
export const messageContext = (message: { match_id: string; sender_id: string; kind: string; client_id: string }) =>
  JSON.stringify(["dateza-message", message.match_id, message.sender_id, message.kind, message.client_id]);

/** Versioned authenticated context for an edited message (edit_version >= 1). Prevents rollback/replay. */
export const messageEditContext = (
  message: { match_id: string; sender_id: string; kind: string; client_id: string },
  editVersion: number
) => JSON.stringify(["dateza-message-edit", message.match_id, message.sender_id, message.kind, message.client_id, editVersion]);

/** A note sent with a like exists before there is a match. */
export const noteContext = (senderId: string, recipientId: string) => JSON.stringify(["dateza-note", senderId, recipientId]);

export interface Envelope { senderKey: string; recipientKey: string; salt: Uint8Array; sealed: Uint8Array }

export function parseEnvelope(text: string): Envelope {
  const bytes = fromBase64Url(text);
  if (bytes[0] !== VERSION || bytes.length < HEADER_BYTES + COMMIT_BYTES + TAG_BYTES) throw new Error("Unknown message format");
  return {
    senderKey: toBase64Url(bytes.subarray(1, 1 + KEY_BYTES)),
    recipientKey: toBase64Url(bytes.subarray(1 + KEY_BYTES, 1 + KEY_BYTES * 2)),
    salt: bytes.subarray(1 + KEY_BYTES * 2, HEADER_BYTES),
    sealed: bytes.subarray(HEADER_BYTES),
  };
}

export function sealText(privateKey: string, recipientKey: string, text: string, context: string, random: RandomBytes): string {
  const salt = random(SALT_BYTES);
  const key = messageKeyFrom(conversationKey(privateKey, recipientKey), salt);
  return toBase64Url(concat(
    Uint8Array.of(VERSION), fromBase64Url(publicKeyOf(privateKey)), fromBase64Url(recipientKey), salt,
    sealWithKey(key, utf8(text), context)
  ));
}

export function openText(conversation: Uint8Array, envelope: Envelope, context: string): string {
  return fromUtf8(openWithKey(messageKeyFrom(conversation, envelope.salt), envelope.sealed, context));
}

/** Opens this one message and no other. Sent only when a member reports the message. */
export const revealKey = (conversation: Uint8Array, envelope: Envelope) => toBase64Url(messageKeyFrom(conversation, envelope.salt));

// ---- Photos ---------------------------------------------------------------------------

const PHOTO_CONTEXT = "dateza-photo";
const VOICE_CONTEXT = "dateza-voice-v1";

/** Locks a photo with a new key. The key travels inside the encrypted message. */
export function sealPhoto(photo: Uint8Array, random: RandomBytes): { key: string; sealed: Uint8Array } {
  const key = random(KEY_BYTES);
  return { key: toBase64Url(key), sealed: sealWithKey(key, photo, PHOTO_CONTEXT) };
}

export const openPhoto = (key: string, sealed: Uint8Array) => openWithKey(fromBase64Url(key), sealed, PHOTO_CONTEXT);

/** Locks a voice note with a fresh per-attachment key using a dedicated voice AAD domain. */
export function sealVoice(audio: Uint8Array, random: RandomBytes): { key: string; sealed: Uint8Array } {
  const key = random(KEY_BYTES);
  return { key: toBase64Url(key), sealed: sealWithKey(key, audio, VOICE_CONTEXT) };
}

export const openVoice = (key: string, sealed: Uint8Array) => openWithKey(fromBase64Url(key), sealed, VOICE_CONTEXT);

// ---- Recovery code ----------------------------------------------------------------------

// No I, L, O or U, which are easy to misread.
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 24;

/** 120 random bits as XXXX-XXXX-XXXX-XXXX-XXXX-XXXX. */
export function newRecoveryCode(random: RandomBytes): string {
  // 256 is a multiple of 32, so every character is equally likely.
  const characters = Array.from(random(CODE_LENGTH), byte => CODE_ALPHABET[byte % 32]).join("");
  return characters.match(/.{4}/g)!.join("-");
}

/** Accepts any case, spacing and the usual misreadings. Returns null if it cannot be a recovery code. */
export function normalizeRecoveryCode(input: string): string | null {
  const text = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (text.length !== CODE_LENGTH || [...text].some(char => !CODE_ALPHABET.includes(char))) return null;
  return text.match(/.{4}/g)!.join("-");
}

const backupContext = (userId: string) => JSON.stringify(["dateza-backup", userId]);
const backupKey = (code: string, salt: Uint8Array) => hkdf(sha256, utf8(code), salt, utf8("dateza-e2ee-v1 backup"), KEY_BYTES);

export function sealBackup(code: string, userId: string, privateKeys: string[], random: RandomBytes): string {
  const salt = random(SALT_BYTES);
  return toBase64Url(concat(Uint8Array.of(VERSION), salt,
    sealWithKey(backupKey(code, salt), utf8(JSON.stringify(privateKeys)), backupContext(userId))));
}

/** Throws if the code is wrong. */
export function openBackup(code: string, userId: string, backup: string): string[] {
  const bytes = fromBase64Url(backup);
  if (bytes[0] !== VERSION) throw new Error("Unknown backup format");
  const salt = bytes.subarray(1, 1 + SALT_BYTES);
  return JSON.parse(fromUtf8(openWithKey(backupKey(code, salt), bytes.subarray(1 + SALT_BYTES), backupContext(userId))));
}

// ---- Safety number ------------------------------------------------------------------------

/** Twelve groups of five digits. Both people see the same number only if each has the other's real key. */
export function safetyNumber(a: { id: string; key: string }, b: { id: string; key: string }): string {
  const people = [JSON.stringify([a.id, a.key]), JSON.stringify([b.id, b.key])].sort();
  const digest = sha512(utf8(`dateza-e2ee-v1 safety number|${people.join("|")}`));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    // Five bytes stay below 2^53, so ordinary numbers are exact.
    const value = digest.subarray(i * 5, i * 5 + 5).reduce((total, byte) => total * 256 + byte, 0);
    groups.push(String(value % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}
