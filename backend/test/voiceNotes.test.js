// Pure database-free unit tests for UPG-05 voice note guards and transcription provider handling.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const voice = require("../voiceNotes");
const tr = require("../transcription");

test("looksLikePlaintextAudio detects WAV, Ogg, FLAC, MP3, WebM, and MP4 headers while allowing ciphertext", () => {
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ")), true);
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from("OggS\x00\x02\x00\x00")), true);
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from("fLaC\x00\x00\x00\x22")), true);
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from("ID3\x03\x00\x00\x00\x00")), true);
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])), true);
  assert.equal(voice.looksLikePlaintextAudio(Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])), true);

  // Random ChaCha20-Poly1305 ciphertext should not look like plaintext audio
  const fakeCipher = Buffer.concat([Buffer.from([0x41, 0x19, 0x88, 0x03, 0x11, 0x22, 0x33, 0x44]), crypto.randomBytes(80)]);
  assert.equal(voice.looksLikePlaintextAudio(fakeCipher), false);
});

test("normalizeCodec accepts supported codecs (stripping codec params) and rejects others", () => {
  assert.equal(voice.normalizeCodec("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(voice.normalizeCodec("AUDIO/MP4"), "audio/mp4");
  assert.equal(voice.normalizeCodec("audio/ogg; codecs=opus"), "audio/ogg");
  assert.equal(voice.normalizeCodec("audio/m4a"), "audio/m4a");
  assert.equal(voice.normalizeCodec("video/mp4"), null);
  assert.equal(voice.normalizeCodec("text/plain"), null);
  assert.equal(voice.normalizeCodec(null), null);
});

test("DisabledTranscriptionProvider fails closed with 503 and HttpWhisperTranscriptionProvider enforces timeout", async () => {
  const disabled = new tr.DisabledTranscriptionProvider();
  assert.equal(disabled.configured, false);
  await assert.rejects(
    () => disabled.transcribe({ audioBuffer: Buffer.from("abc"), codec: "audio/webm", language: "en" }),
    (err) => err instanceof tr.TranscriptionError && err.code === "transcription_not_configured" && err.status === 503
  );

  // Verify timeout aborts cleanly with 504 transcription_timeout using a local stalled HTTP server
  const http = require("node:http");
  const stalled = http.createServer(() => {
    // Intentionally never respond
  });
  await new Promise((r) => stalled.listen(0, "127.0.0.1", r));
  try {
    const provider = new tr.HttpWhisperTranscriptionProvider({
      endpoint: `http://127.0.0.1:${stalled.address().port}/transcribe`,
      timeoutMs: 120,
    });
    await assert.rejects(
      () => provider.transcribe({ audioBuffer: Buffer.from("OggS1234"), codec: "audio/ogg", language: "en", timeoutMs: 120 }),
      (err) => err instanceof tr.TranscriptionError && err.code === "transcription_timeout" && err.status === 504
    );
  } finally {
    stalled.close();
  }
});

test("SUPPORTED_LANGUAGES marks English supported-when-configured and Sinhala/Tamil unverified", () => {
  assert.equal(tr.SUPPORTED_LANGUAGES.en.evaluation_status, "supported_when_provider_configured");
  assert.match(tr.SUPPORTED_LANGUAGES.si.evaluation_status, /unverified|native_review/i);
  assert.match(tr.SUPPORTED_LANGUAGES.ta.evaluation_status, /unverified|native_review/i);
});
