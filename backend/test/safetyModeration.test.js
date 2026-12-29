// Pure database-free unit tests for UPG-07 risk engine, scam detector,
// EXIF/metadata media sanitization, disabled video-story gate, and triage helper.
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const risk = require("../safety/riskEngine");
const scam = require("../safety/scamDetector");
const mediaMod = require("../safety/mediaModeration");
const triage = require("../safety/triage");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makePngWithMetadata(metaText = "GPS:6.9271,79.8612") {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const raw = Buffer.from([0, 10, 200, 0, 200, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("eXIf", Buffer.from("Exif\0\0" + metaText)),
    pngChunk("tEXt", Buffer.from("Comment\0" + metaText)),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeMinimalJpegWithExif(secret = "GPS-COORDS-EXIF-SECRET") {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 JFIF
  const jfifBody = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const app0 = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, jfifBody.length + 2]), jfifBody]);
  // APP1 EXIF containing GPS marker
  const exifPayload = Buffer.from("Exif\0\0" + secret);
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(exifPayload.length + 2, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);
  // COM segment
  const comPayload = Buffer.from("camera-serial-12345");
  const comLen = Buffer.alloc(2);
  comLen.writeUInt16BE(comPayload.length + 2, 0);
  const com = Buffer.concat([Buffer.from([0xff, 0xfe]), comLen, comPayload]);
  // SOF0 with 640x480
  const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00]);
  // SOS + minimal scan + EOI
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, com, sof0, sos]);
}

test("riskEngine caps single-type noisy signals (preventing false high-risk on legitimate high-activity users) and ignores expired signals", () => {
  const activeUser = risk.evaluateRiskSignals([
    { signal_type: "swipe_rate_high", weight: 20, reason: "High swipe rate" },
    { signal_type: "swipe_rate_high", weight: 20, reason: "High swipe rate" },
    { signal_type: "swipe_rate_high", weight: 20, reason: "High swipe rate" },
  ]);
  assert.equal(activeUser.score, 30, "per-type cap keeps swipe bursts alone from reaching high risk");
  assert.equal(activeUser.level, "elevated");
  assert.equal(activeUser.advisory_only, true);
  assert.ok(activeUser.reasons.length === 1);

  const expiredOnly = risk.evaluateRiskSignals([
    { signal_type: "repeated_reports", weight: 50, reason: "Old report", expires_at: "2020-01-01T00:00:00Z" },
  ]);
  assert.equal(expiredOnly.score, 0);
  assert.equal(expiredOnly.level, "low");

  const corroborated = risk.evaluateRiskSignals([
    { signal_type: "repeated_reports", weight: 40, reason: "Reported by 3 distinct members" },
    { signal_type: "suspicious_public_content", weight: 25, reason: "Scam link in public bio" },
  ]);
  assert.equal(corroborated.score, 65);
  assert.equal(corroborated.level, "high");
  assert.equal(corroborated.reasons.length, 2);
});

test("scamDetector catches suspicious links, OTP/crypto phishing, and Sinhala/Tamil/Singlish lures while passing benign messages", () => {
  for (const bad of [
    "Visit https://bit.ly/claim-prize now",
    "Go to http://203.0.113.5/verify",
    "Send me the 6-digit code to verify",
    "Crypto trading guaranteed returns via USDT",
    "salli ewanna ikmanata machan",
    "හදිසියි සල්ලි එවන්න",
    "உடனே பணம் அனுப்ப முடியுமா",
  ]) {
    const r = scam.analyzeTextForScam(bad);
    assert.equal(r.suspicious, true, bad);
    assert.ok(r.reasons.length >= 1, bad);
  }
  for (const ok of [
    "Hey, want to grab coffee near the park?",
    "ආයුබෝවන්, කොහොමද ඔයාට?",
    "வணக்கம், நலமா?",
    "kohomada, weekend eke monawada karanne?",
  ]) {
    assert.equal(scam.analyzeTextForScam(ok).suspicious, false, ok);
  }
});

test("sanitizePublicImage strips EXIF/GPS/COM metadata from JPEG and eXIf/tEXt from PNG, rejects SVG/HTML, and keeps video stories disabled by default", () => {
  assert.equal(mediaMod.isVideoStoriesEnabled(), false);

  const dirtyPng = makePngWithMetadata("GPS:6.9271,79.8612");
  assert.equal(dirtyPng.includes(Buffer.from("GPS:6.9271")), true);
  const cleanPng = mediaMod.sanitizePublicImage(dirtyPng);
  assert.equal(cleanPng.ok, true);
  assert.equal(cleanPng.metadataStripped, true);
  assert.equal(cleanPng.buffer.includes(Buffer.from("GPS:6.9271")), false, "PNG EXIF/tEXt must be removed");
  assert.equal(cleanPng.buffer.includes(Buffer.from("IHDR")), true);
  assert.equal(cleanPng.buffer.includes(Buffer.from("IDAT")), true);

  const dirtyJpeg = makeMinimalJpegWithExif("GPS-COORDS-EXIF-SECRET");
  assert.equal(dirtyJpeg.includes(Buffer.from("GPS-COORDS-EXIF-SECRET")), true);
  const cleanJpeg = mediaMod.sanitizePublicImage(dirtyJpeg);
  assert.equal(cleanJpeg.ok, true);
  assert.equal(cleanJpeg.metadataStripped, true);
  assert.equal(cleanJpeg.buffer.includes(Buffer.from("GPS-COORDS-EXIF-SECRET")), false, "JPEG APP1 EXIF must be removed");
  assert.equal(cleanJpeg.buffer.includes(Buffer.from("camera-serial-12345")), false, "JPEG COM must be removed");
  assert.deepEqual(cleanJpeg.dimensions, { width: 640, height: 480 });

  const svgAttack = mediaMod.sanitizePublicImage(Buffer.from("<svg onload=alert(1)></svg>"));
  assert.equal(svgAttack.ok, false);
  assert.equal(svgAttack.code, "unsafe_media_signature");
});

test("triage helper prioritizes underage as critical, summarizes only authorized evidence, and forbids autonomous bans", () => {
  const underage = triage.buildAuthorizedTriageSummary({ reason: "underage", details: "Claims to be 16" });
  assert.equal(underage.severity, "critical");
  assert.equal(underage.human_review_required, true);
  assert.equal(underage.autonomous_ban_allowed, false);

  const scamReport = triage.buildAuthorizedTriageSummary({
    reason: "scam",
    openedMessageText: "Please send me the 6-digit code now via http://198.51.100.1/x",
  });
  assert.equal(scamReport.severity, "high");
  assert.equal(scamReport.suggested_category, "scam");
});
