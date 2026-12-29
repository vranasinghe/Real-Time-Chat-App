// The server's reading of encrypted messages, checked against vectors written by the app (mobile/lib/e2ee/core.ts).
const test = require("node:test");
const assert = require("node:assert/strict");
const vectors = require("./fixtures/e2ee-vectors.json");
const { envelopeKeys, maxEnvelopeLength, messageContext, messageEditContext, messageContextFor, noteContext, openWithMessageKey } = require("../messageEnvelope");
const { sealForTest, newPublicKey } = require("./sealForTest");

test("a revealed key opens exactly the message the app locked", () => {
  for (const { envelope, messageKey, context, text } of vectors.messages) {
    assert.equal(openWithMessageKey(envelope, messageKey, context), text);
    assert.equal(openWithMessageKey(envelope, messageKey, context + " "), null, "another context");
    assert.equal(openWithMessageKey(envelope, vectors.recipientPrivateKey, context), null, "another key");
    const changed = Buffer.from(envelope, "base64url");
    changed[changed.length - 1] ^= 1;
    assert.equal(openWithMessageKey(changed.toString("base64url"), messageKey, context), null, "changed text");
  }
  for (const key of [undefined, null, 5, {}, "", "x"]) {
    assert.equal(openWithMessageKey(vectors.messages[0].envelope, key, vectors.messages[0].context), null);
  }
});

test("the contexts are the ones the app uses", () => {
  const [message, , note] = vectors.messages;
  const [, match_id, sender_id, kind, client_id] = JSON.parse(message.context);
  assert.equal(messageContext({ match_id, sender_id, kind, client_id }), message.context);
  assert.equal(noteContext("usr_a", "usr_b"), note.context);
});

test("envelopeKeys names both keys and refuses anything that is not an envelope", () => {
  const sender = newPublicKey();
  const recipient = newPublicKey();
  assert.deepEqual(envelopeKeys(sealForTest(sender, recipient, "hi", "c").envelope), { senderKey: sender, recipientKey: recipient });
  for (const bad of ["", "hello", "hello there", "A".repeat(400), null, 5]) assert.equal(envelopeKeys(bad), null, String(bad));
});

test("the longest allowed text fits in the longest allowed envelope, in any script", () => {
  for (const text of ["x".repeat(2000), "ක".repeat(2000), "💜".repeat(1000)]) {
    assert.ok(sealForTest(newPublicKey(), newPublicKey(), text, "c").envelope.length <= maxEnvelopeLength(2000));
  }
});

test("versioned messageEditContext binds edited envelopes to their edit_version", () => {
  const msg = { match_id: "m1", sender_id: "u1", kind: "text", client_id: "00000000-0000-4000-8000-000000000001" };
  assert.equal(messageContextFor({ ...msg, edit_version: 0 }), messageContext(msg));
  assert.equal(messageContextFor({ ...msg, edit_version: 1 }), messageEditContext(msg, 1));
  const { envelope, messageKey } = sealForTest(newPublicKey(), newPublicKey(), "Edited text", messageEditContext(msg, 1));
  assert.equal(openWithMessageKey(envelope, messageKey, messageContextFor({ ...msg, edit_version: 1 })), "Edited text");
  assert.equal(openWithMessageKey(envelope, messageKey, messageContextFor({ ...msg, edit_version: 0 })), null);
  assert.equal(openWithMessageKey(envelope, messageKey, messageContextFor({ ...msg, edit_version: 2 })), null);
});
