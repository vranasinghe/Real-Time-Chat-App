// Database-free unit tests for input validation and image handling.
// Run: npm test

process.env.JWT_SECRET = "test-secret-test-secret-test-secret-123";
process.env.DATABASE_URL = "postgresql://nobody:nobody@127.0.0.1:1/none"; // never connected to
process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");

const swipes = require("../swipes");
const { detectImageType, MAX_IMAGE_BYTES } = require("../images");
const { normalizePhotoList } = require("../photoUtils");

test("validateSwipe accepts a normal like and trims the note", () => {
  const r = swipes.validateSwipe({ swipee_id: " usr_b ", direction: "like", message: "  hi  " }, "usr_a");
  assert.deepEqual(r, { swipeeId: "usr_b", direction: "like", message: "hi", encrypted: false });
});

test("validateSwipe rejects bad direction, self swipes, missing ids and long or non-text notes", () => {
  assert.match(swipes.validateSwipe({ swipee_id: "b", direction: "love" }, "a").error, /like, pass or super/);
  assert.match(swipes.validateSwipe({ swipee_id: "a", direction: "like" }, "a").error, /yourself/);
  assert.match(swipes.validateSwipe({ direction: "like" }, "a").error, /required/);
  assert.match(swipes.validateSwipe({ swipee_id: 5, direction: "like" }, "a").error, /required/);
  assert.match(swipes.validateSwipe({ swipee_id: "b", direction: "like", message: "x".repeat(501) }, "a").error, /500/);
  assert.match(swipes.validateSwipe({ swipee_id: "b", direction: "like", message: { a: 1 } }, "a").error, /text/);
});

test("detectImageType identifies formats from file bytes, not from claims", () => {
  assert.equal(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
  assert.equal(detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(detectImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "ascii")), "image/webp");
  assert.equal(detectImageType(Buffer.from("GIF89a....", "ascii")), "image/gif");
  assert.equal(detectImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null, "SVG is refused");
  assert.equal(detectImageType(Buffer.from("<?php echo 1; ?>")), null);
  assert.equal(detectImageType(Buffer.alloc(0)), null);
});

test("image size limit is 5 MB", () => {
  assert.equal(MAX_IMAGE_BYTES, 5 * 1024 * 1024);
});

test("normalizePhotoList keeps own images and web URLs, drops device-only references", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";
  const out = normalizePhotoList([
    `https://real-time-chat-app-qsrn.onrender.com/api/images/${id.toUpperCase()}`,
    `/api/images/${id}`,
    "https://images.example.com/a.jpg",
    "blob:http://localhost/abc",
    "file:///data/user/0/photo.jpg",
    "content://media/external/1",
    "data:image/png;base64,AAAA",
    "",
    42,
  ]);
  assert.deepEqual(out, [`/api/images/${id}`, `/api/images/${id}`, "https://images.example.com/a.jpg"]);
});

const auth = require("../auth");

test("validateProfileInput only returns the fields that were sent (so updates never wipe the rest)", () => {
  const r = auth.router.validateProfileInput({ photos: ["/api/images/123e4567-e89b-12d3-a456-426614174000"] });
  assert.deepEqual(Object.keys(r.fields), ["photos"]);
});

test("validateProfileInput never accepts a date of birth: it is set during onboarding only", () => {
  const out = (b) => auth.router.validateProfileInput(b);
  for (const birthdate of ["1990-01-01", "2010-01-01", "not a date", "2008-02-30", "", null, 123]) {
    assert.equal(out({ birthdate }).code, "use_onboarding", JSON.stringify(birthdate));
    assert.equal(out({ birthdate }).fields, undefined);
  }
});

test("validateProfileInput accepts only the offered gender, interested-in and height values", () => {
  const out = (b) => auth.router.validateProfileInput(b);
  assert.deepEqual(out({ gender: "female", looking_for: "everyone", height_cm: 170 }).fields, { gender: "female", looking_for: "everyone", height_cm: 170 });
  assert.equal(out({ height_cm: null }).fields.height_cm, null, "null clears the height");
  for (const bad of [{ gender: "Male" }, { gender: "" }, { gender: 1 }, { looking_for: "women" }, { looking_for: "" }, { height_cm: 50 }, { height_cm: 300 }, { height_cm: 170.5 }]) {
    assert.ok(out(bad).error, JSON.stringify(bad));
  }
});

test("validateProfileInput never reads completion, status or verification fields", () => {
  const r = auth.router.validateProfileInput({ bio: "hi", profile_completed_at: "2020-01-01", status: "active", email_verified_at: "2020-01-01", onboarding_done: ["photos"], is_demo: true });
  assert.deepEqual(Object.keys(r.fields), ["bio"]);
});

test("validateProfileInput rejects bad types and oversize values", () => {
  const v = (b) => auth.router.validateProfileInput(b).error;
  assert.match(v({ bio: "x".repeat(1001) }), /1000/);
  assert.match(v({ height_cm: "tall" }), /height/);
  assert.match(v({ interests: "music" }), /interests/);
  assert.match(v({ interests: Array(31).fill("a") }), /interests/);
  assert.match(v({ photos: Array(13).fill("/api/images/x") }), /photos/);
  assert.match(v({ name: "   " }), /name/);
  assert.match(v({ lat: 999 }), /lat/);
});

test("toPublicProfile keeps only the public fields: coordinates, birthdate and account internals are dropped even if selected", () => {
  const profilesRouter = require("../profiles");
  const row = {
    id: "usr_1", name: "A", birthdate: "1990-01-01", gender: "female", looking_for: "male", bio: "b", height_cm: 170,
    interests: ["x"], photos: ["/api/images/1"], is_online: true, match_percent: 40, swipe_message: null, public_keys: [], swipe_message_encrypted: null,
    age: 36, city: "Colombo", languages: ["si"], relationship_intention: "figuring_out",
    compatibility_score: 78, shared_interests: ["x"], recommendation_reasons: ["Matches your discovery preferences"], recommendation_version: "content-v1",
    preferences: { min_age: 22, max_age: 35, city: "Galle" }, cand_pref_min_age: 22, cand_pref_max_age: 35,
    privacy_settings: { show_online_status: true, show_city: true, discoverable: true, read_receipts: true },
    lat: 6.9271, lng: 79.8612, latitude: 1, longitude: 2, email: "a@example.com", password: "hash", token_version: 3, is_demo: false, email_verified_at: "x",
  };
  const out = profilesRouter.toPublicProfile(row);
  assert.deepEqual(Object.keys(out).sort(), [...profilesRouter.PUBLIC_PROFILE_FIELDS].sort());
  for (const secret of ["birthdate", "lat", "lng", "latitude", "longitude", "email", "password", "token_version", "is_demo", "email_verified_at", "privacy_settings", "preferences", "cand_pref_min_age", "cand_pref_max_age"]) {
    assert.ok(!(secret in out), secret + " must not be exposed");
  }
  assert.equal(out.age, 36);
  assert.ok(!profilesRouter.PUBLIC_PROFILE_FIELDS.some((f) => /^(lat|lng|lon|geo|coord|location|birthdate)/i.test(f)), "the whitelist never lists a location or full birthdate field");

  const masked = profilesRouter.toPublicProfile({
    ...row,
    privacy_settings: { show_online_status: false, show_city: false, discoverable: true, read_receipts: false },
  });
  assert.equal(masked.is_online, false, "show_online_status=false masks online presence");
  assert.equal("city" in masked, false, "show_city=false strips city");
});

test("privacy settings validation accepts only known booleans and verification never fakes verified badges", async () => {
  const lifecycle = require("../accountLifecycle");
  const verification = require("../verification");

  assert.deepEqual(lifecycle.validatePrivacyPatch({ show_city: false, read_receipts: true }).patch, { show_city: false, read_receipts: true });
  assert.ok(lifecycle.validatePrivacyPatch({}).error);
  assert.ok(lifecycle.validatePrivacyPatch({ show_city: "yes" }).error);
  assert.ok(lifecycle.validatePrivacyPatch({ unknown_flag: true }).error);

  const summary = verification.summarizeVerification({ email_verified_at: new Date().toISOString() });
  assert.equal(summary.email_verified, true);
  assert.equal(summary.identity_status, "unverified");
  assert.equal(summary.age_assurance_status, "self_declared");
  assert.equal(summary.verified_badge_eligible, false, "email verification alone never unlocks verified identity badge");
  assert.equal(summary.self_declared_age_only, true);
  await assert.rejects(() => verification.activeProvider.startSession({ userId: "u1", kind: "identity" }), /not configured/i);
});

test("validateProfileInput refuses precise coordinates instead of storing them", () => {
  const r = (b) => auth.router.validateProfileInput(b);
  for (const body of [{ lat: 6.9271, lng: 79.8612 }, { lat: 6.9271 }, { lng: 79.8612 }, { lat: "6.9", lng: "79.8" }, { lat: 0, lng: 0 }]) {
    const out = r(body);
    assert.equal(out.code, "location_not_supported", JSON.stringify(body));
    assert.equal(out.fields, undefined, "nothing from the body is accepted when coordinates are present");
  }
  assert.deepEqual(Object.keys(r({ lat: null, lng: null, bio: "hi" }).fields), ["bio"], "null means nothing to store and is tolerated");
});
