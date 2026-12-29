// Tests for the encryption core. Run with `npm test` in mobile/ (Node 22.18 or later runs TypeScript directly).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import * as e2ee from "../lib/e2ee/core.ts";

const random = length => new Uint8Array(randomBytes(length));
const vectors = JSON.parse(readFileSync(new URL("../../backend/test/fixtures/e2ee-vectors.json", import.meta.url), "utf8"));

const alice = e2ee.newPrivateKey(random);
const bob = e2ee.newPrivateKey(random);
const eve = e2ee.newPrivateKey(random);
const pub = e2ee.publicKeyOf;
const message = { match_id: "match_1", sender_id: "alice", kind: "text", client_id: "0b0f7f0e-0000-4000-8000-000000000001" };
const context = e2ee.messageContext(message);
const open = (privateKey, theirKey, envelope, ctx = context) =>
  e2ee.openText(e2ee.conversationKey(privateKey, theirKey), e2ee.parseEnvelope(envelope), ctx);

test("both people can open a message, in any language, and nobody else can", () => {
  for (const text of ["Hello", "හලෝ, කොහොමද?", "👩‍👩‍👧‍👦 வணக்கம்", "x".repeat(2000)]) {
    const envelope = e2ee.sealText(alice, pub(bob), text, context, random);
    assert.equal(open(bob, pub(alice), envelope), text);
    assert.equal(open(alice, pub(bob), envelope), text, "the sender can read it back");
    assert.throws(() => open(eve, pub(alice), envelope));
    assert.throws(() => open(eve, pub(bob), envelope));
  }
});

test("the envelope names both keys and never contains the text or repeats itself", () => {
  const first = e2ee.sealText(alice, pub(bob), "secret text", context, random);
  const second = e2ee.sealText(alice, pub(bob), "secret text", context, random);
  assert.notEqual(first, second);
  assert.ok(!Buffer.from(first, "base64url").includes("secret text"));
  const parsed = e2ee.parseEnvelope(first);
  assert.equal(parsed.senderKey, pub(alice));
  assert.equal(parsed.recipientKey, pub(bob));
});

test("changing any byte, or moving the message elsewhere, makes it unreadable", () => {
  const envelope = e2ee.sealText(alice, pub(bob), "meet at 6", context, random);
  const bytes = Buffer.from(envelope, "base64url");
  // After the public keys: the random part, the commitment, the text and the tag.
  for (let i = 65; i < bytes.length; i++) {
    const changed = Buffer.from(bytes);
    changed[i] ^= 1;
    assert.throws(() => open(bob, pub(alice), changed.toString("base64url")), `byte ${i}`);
  }
  for (const change of [{ match_id: "match_2" }, { sender_id: "bob" }, { kind: "image" }, { client_id: "0b0f7f0e-0000-4000-8000-000000000002" }]) {
    assert.throws(() => open(bob, pub(alice), envelope, e2ee.messageContext({ ...message, ...change })), JSON.stringify(change));
  }
  assert.throws(() => e2ee.parseEnvelope("hello there"));
  assert.throws(() => e2ee.parseEnvelope(""));
});

test("a revealed key opens its own message only", () => {
  const conversation = e2ee.conversationKey(bob, pub(alice));
  const [one, two] = ["reported", "private"].map(text => e2ee.parseEnvelope(e2ee.sealText(alice, pub(bob), text, context, random)));
  const key = e2ee.fromBase64Url(e2ee.revealKey(conversation, one));
  assert.equal(new TextDecoder().decode(e2ee.openWithKey(key, one.sealed, context)), "reported");
  assert.throws(() => e2ee.openWithKey(key, two.sealed, context));
});

test("photos open with their key only", () => {
  const photo = random(300000);
  const { key, sealed } = e2ee.sealPhoto(photo, random);
  assert.deepEqual(e2ee.openPhoto(key, sealed), photo);
  assert.throws(() => e2ee.openPhoto(e2ee.toBase64Url(random(32)), sealed));
});

test("the recovery code restores the keys for its own account only", () => {
  const code = e2ee.newRecoveryCode(random);
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$/);
  const backup = e2ee.sealBackup(code, "alice", [eve, alice], random);
  assert.deepEqual(e2ee.openBackup(code, "alice", backup), [eve, alice]);
  assert.throws(() => e2ee.openBackup(e2ee.newRecoveryCode(random), "alice", backup));
  assert.throws(() => e2ee.openBackup(code, "bob", backup));
});

test("recovery codes can be typed carelessly", () => {
  assert.equal(e2ee.normalizeRecoveryCode(" abcd efgh-jkmn pqrs tvwx yz01 "), "ABCD-EFGH-JKMN-PQRS-TVWX-YZ01");
  assert.equal(e2ee.normalizeRecoveryCode("oil0-0000-0000-0000-0000-0000"), "0110-0000-0000-0000-0000-0000");
  for (const bad of ["", "ABCD", "UUUU-0000-0000-0000-0000-0000", "0000-0000-0000-0000-0000-00000"]) {
    assert.equal(e2ee.normalizeRecoveryCode(bad), null);
  }
});

test("the safety number matches on both sides and changes with either key", () => {
  const a = { id: "alice", key: pub(alice) };
  const b = { id: "bob", key: pub(bob) };
  const number = e2ee.safetyNumber(a, b);
  assert.match(number, /^(\d{5} ){11}\d{5}$/);
  assert.equal(e2ee.safetyNumber(b, a), number);
  assert.notEqual(e2ee.safetyNumber(a, { id: "bob", key: pub(eve) }), number);
});

test("the shared vectors still open, so messages stored earlier stay readable and the server agrees", () => {
  assert.ok(vectors.messages.length >= 3);
  for (const vector of vectors.messages) {
    const envelope = e2ee.parseEnvelope(vector.envelope);
    const conversation = e2ee.conversationKey(vectors.recipientPrivateKey, envelope.senderKey);
    assert.equal(e2ee.openText(conversation, envelope, vector.context), vector.text);
    assert.equal(e2ee.revealKey(conversation, envelope), vector.messageKey);
  }
  assert.deepEqual(e2ee.openBackup(vectors.backup.code, vectors.backup.userId, vectors.backup.sealed), vectors.backup.privateKeys);
});

test("wrong sender, wrong recipient, cross-conversation replay, and key rotation behave safely", () => {
  const env = e2ee.sealText(alice, pub(bob), "authenticated payload", context, random);
  const parsed = e2ee.parseEnvelope(env);

  // Wrong sender in context AAD fails authentication
  const wrongSenderCtx = e2ee.messageContext({ ...message, sender_id: "eve" });
  assert.throws(() => e2ee.openText(e2ee.conversationKey(bob, pub(alice)), parsed, wrongSenderCtx));

  // Wrong recipient private key fails authentication
  assert.throws(() => e2ee.openText(e2ee.conversationKey(eve, pub(alice)), parsed, context));

  // Cross-conversation replay (different match_id) fails authentication
  const otherMatchCtx = e2ee.messageContext({ ...message, match_id: "match_other" });
  assert.throws(() => e2ee.openText(e2ee.conversationKey(bob, pub(alice)), parsed, otherMatchCtx));

  // Key rotation: Alice rotates to alice2; old key still opens old message, new key opens new message only
  const alice2 = e2ee.newPrivateKey(random);
  const rotatedEnv = e2ee.sealText(alice2, pub(bob), "after rotation", context, random);
  assert.equal(open(bob, pub(alice2), rotatedEnv), "after rotation");
  assert.throws(() => open(bob, pub(alice), rotatedEnv), "old key cannot open post-rotation message");
  assert.equal(open(bob, pub(alice), env), "authenticated payload", "old message stays readable with historical key");
});
