// Pure client unit tests for UPG-05 encrypted voice notes: attachment encryption, corruption,
// wrong key, domain separation vs photo encryption, metadata serialization, and offline outbox retry.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { openPhoto, openVoice, sealPhoto, sealVoice } from "../lib/e2ee/core.ts";
import {
  formatVoiceDuration,
  normalizeVoiceCodec,
  normalizeWaveform,
  parseVoiceContent,
  serializeVoiceContent,
} from "../lib/voiceCrypto.ts";
import {
  enqueueEncryptedOutbox,
  markOutboxDelivered,
  selectNextDeliverable,
  updateOutboxStatus,
} from "../lib/outbox.ts";

const rand = (n) => new Uint8Array(randomBytes(n));

test("sealVoice and openVoice encrypt/decrypt audio bytes and reject corruption, wrong key, or photo cross-domain", () => {
  const original = new Uint8Array(randomBytes(2048));
  const { key, sealed } = sealVoice(original, rand);

  // Overhead is exactly 48 bytes (32B commitment + 16B Poly1305 tag)
  assert.equal(sealed.length, original.length + 48);
  assert.deepEqual(openVoice(key, sealed), original);

  // Corrupting ANY byte in ciphertext fails authentication
  const corrupted = new Uint8Array(sealed);
  corrupted[corrupted.length - 10] ^= 0xff;
  assert.throws(() => openVoice(key, corrupted));

  // Wrong attachment key fails commitment check
  const other = sealVoice(original, rand);
  assert.throws(() => openVoice(other.key, sealed));

  // Photo attachment cannot be opened as voice, and voice cannot be opened as photo (AAD domain separation)
  const photo = sealPhoto(original, rand);
  assert.throws(() => openVoice(photo.key, photo.sealed));
  assert.throws(() => openPhoto(key, sealed));
});

test("voice metadata serialization validates UUID, key, codec, duration limits, and waveform", () => {
  const { key } = sealVoice(new Uint8Array([1, 2, 3, 4]), rand);
  const validId = "123e4567-e89b-42d3-a456-426614174000";

  const serialized = serializeVoiceContent({
    id: validId,
    key,
    codec: "audio/webm",
    duration_ms: 8400,
    waveform: [0.1, 0.9, 0.5],
  });
  const parsed = parseVoiceContent(serialized);
  assert.ok(parsed);
  assert.equal(parsed.id, validId);
  assert.equal(parsed.key, key);
  assert.equal(parsed.codec, "audio/webm");
  assert.equal(parsed.duration_ms, 8400);
  assert.equal(parsed.waveform.length, 24);

  // Reject invalid duration, bad codec, malformed key
  assert.throws(() => serializeVoiceContent({ id: validId, key, codec: "audio/webm", duration_ms: 100 }));
  assert.throws(() => serializeVoiceContent({ id: validId, key, codec: "audio/webm", duration_ms: 180_000 }));
  assert.throws(() => serializeVoiceContent({ id: validId, key: "short", codec: "audio/webm", duration_ms: 3000 }));
  assert.equal(parseVoiceContent("not-json"), null);
  assert.equal(normalizeVoiceCodec("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(normalizeVoiceCodec("text/html"), null);
  assert.equal(formatVoiceDuration(0), "0:00");
  assert.equal(formatVoiceDuration(65400), "1:05");
  assert.equal(normalizeWaveform([]).length, 24);
});

test("encrypted voice message integrates with offline outbox retry preserving client_id and encryption", () => {
  const clientId = "123e4567-e89b-42d3-a456-426614174999";
  let q = enqueueEncryptedOutbox([], {
    client_id: clientId,
    match_id: "match_1",
    sender_id: "usr_a",
    body: "sealed-voice-envelope",
    encrypted: true,
    kind: "voice",
    voice_note_id: "123e4567-e89b-42d3-a456-426614174000",
    voice_duration_ms: 5200,
    created_at: "2026-12-28T10:00:00Z",
    status: "pending",
  });
  assert.equal(q.length, 1);

  q = updateOutboxStatus(q, clientId, "sending");
  q = updateOutboxStatus(q, clientId, "failed", "offline");
  assert.equal(selectNextDeliverable(q, false).length, 0);
  const retryBatch = selectNextDeliverable(q, true);
  assert.equal(retryBatch.length, 1);
  assert.equal(retryBatch[0].client_id, clientId);
  assert.equal(retryBatch[0].kind, "voice");
  assert.equal(retryBatch[0].encrypted, true);

  q = markOutboxDelivered(q, clientId);
  assert.equal(q.length, 0);
});
