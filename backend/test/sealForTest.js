// Writes envelopes in the app's format so the server can be tested without the app. The server never sees how the message
// key was agreed, so a random one is enough here. The real writer is mobile/lib/e2ee/core.ts.
const { createCipheriv, hkdfSync, randomBytes } = require("node:crypto");

const newPublicKey = () => randomBytes(32).toString("base64url");

function seal(messageKey, plain, context) {
  const derived = Buffer.from(hkdfSync("sha256", messageKey, "", "dateza-e2ee-v1 seal", 76));
  const cipher = createCipheriv("chacha20-poly1305", derived.subarray(0, 32), derived.subarray(32, 44), { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context));
  return Buffer.concat([derived.subarray(44), cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function sealForTest(senderKey, recipientKey, text, context) {
  const messageKey = randomBytes(32);
  const envelope = Buffer.concat([
    Buffer.of(1), Buffer.from(senderKey, "base64url"), Buffer.from(recipientKey, "base64url"), randomBytes(32),
    seal(messageKey, Buffer.from(text, "utf8"), context),
  ]).toString("base64url");
  return { envelope, messageKey: messageKey.toString("base64url") };
}

module.exports = { newPublicKey, sealForTest };
