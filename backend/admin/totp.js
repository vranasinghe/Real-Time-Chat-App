// Six-digit authenticator codes (RFC 6238: SHA-1, 30 seconds, as every authenticator app expects) and
// the encryption of their secrets at rest.

const crypto = require("node:crypto");

const STEP_MS = 30 * 1000;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", secret).update(counter).digest();
  const number = mac.readUInt32BE(mac[19] & 15) & 0x7fffffff;
  return String(number % 1000000).padStart(6, "0");
}

/** The time step `code` belongs to, allowing one step of clock difference either way, or null. */
function matchingStep(secret, code, now = Date.now()) {
  if (typeof code !== "string" || !/^[0-9]{6}$/.test(code)) return null;
  const current = Math.floor(now / STEP_MS);
  const given = Buffer.from(code);
  return [current - 1, current, current + 1]
    .filter((step) => crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), given)).at(-1) ?? null;
}

function base32(bytes) {
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("");
  return bits.match(/.{1,5}/g).map((chunk) => BASE32[parseInt(chunk.padEnd(5, "0"), 2)]).join("");
}

function setupLink(secret, email) {
  return `otpauth://totp/${encodeURIComponent(`Dateza staff:${email}`)}?secret=${base32(secret)}&issuer=${encodeURIComponent("Dateza staff")}`;
}

const aesKey = (key) => Buffer.from(crypto.hkdfSync("sha256", key, "", "dateza-staff-totp", 32));

// Bound to the staff id, so a sealed secret copied to another row does not open.
function sealSecret(secret, key, staffId) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey(key), iv).setAAD(Buffer.from(staffId));
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

function openSecret(sealed, key, staffId) {
  const raw = Buffer.from(sealed, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey(key), raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(staffId)).setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
}

module.exports = { base32, codeAt, matchingStep, openSecret, sealSecret, setupLink };
