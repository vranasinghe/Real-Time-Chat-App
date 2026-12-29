// Pure database-free unit tests for the UPG-02 reciprocal recommendation engine.
const test = require("node:test");
const assert = require("node:assert/strict");

const rec = require("../recommendations");

test("normalizeInterests handles empty, duplicates, whitespace, casing, and invalid values", () => {
  const { set, displayByKey } = rec.normalizeInterests([" Hiking ", "hiking", "MUSIC", "", "   ", 42, null, "Photography  Club"]);
  assert.deepEqual([...set].sort(), ["hiking", "music", "photography club"]);
  assert.equal(displayByKey.get("hiking"), "Hiking");
  assert.equal(displayByKey.get("photography club"), "Photography Club");

  assert.equal(rec.normalizeInterests(null).set.size, 0);
  assert.equal(rec.normalizeInterests([]).set.size, 0);
});

test("jaccardSimilarity computes exact |A ∩ B| / |A ∪ B| and returns null for empty sets", () => {
  const a = rec.normalizeInterests(["Hiking", "Coffee", "Photography"]).set;
  const b = rec.normalizeInterests(["hiking", "photography", "Travel"]).set;
  // Intersection = 2 (hiking, photography), Union = 4 -> 0.5
  assert.equal(rec.jaccardSimilarity(a, b), 0.5);
  assert.equal(rec.jaccardSimilarity(a, a), 1);
  assert.equal(rec.jaccardSimilarity(a, new Set(["chess"])), 0);
  assert.equal(rec.jaccardSimilarity(new Set(), b), null);
  assert.equal(rec.jaccardSimilarity(a, new Set()), null);
});

test("languageCompatibility and intentionAlignment handle known, unknown, and missing values", () => {
  const l1 = rec.normalizeLanguages(["en", "si", "INVALID", 123, "EN"]);
  const l2 = rec.normalizeLanguages(["en", "ta"]);
  assert.deepEqual([...l1].sort(), ["en", "si"]);
  const langRes = rec.languageCompatibility(l1, l2);
  assert.ok(langRes.score >= 0.65 && langRes.score <= 1.0);
  assert.deepEqual(langRes.shared, ["en"]);
  assert.equal(rec.languageCompatibility(l1, new Set(["fr"])).score, 0);
  assert.equal(rec.languageCompatibility(new Set(), l2), null);

  assert.equal(rec.intentionAlignment("long_term", "long_term"), 1.0);
  assert.equal(rec.intentionAlignment("long_term", "figuring_out"), 0.65);
  assert.equal(rec.intentionAlignment("long_term", "short_term"), 0.20);
  assert.equal(rec.intentionAlignment("unknown_val", "long_term"), null);
  assert.equal(rec.intentionAlignment(null, "long_term"), null);
});

test("reciprocal geometric mean penalizes one-sided matches without collapsing smooth distinctions", () => {
  const high = 0.95;
  const low = 0.10;
  const arith = rec.combineReciprocal(high, low, "arithmetic"); // 0.525
  const geom = rec.combineReciprocal(high, low, "geometric");   // ~0.308
  const min = rec.combineReciprocal(high, low, "minimum");      // 0.100

  assert.ok(geom < arith - 0.15, "geometric mean strongly penalizes lopsided one-sided scores compared to arithmetic mean");
  assert.ok(geom > min, "geometric mean preserves nuance above raw minimum");

  // Smooth differentiation: (0.90, 0.50) > (0.50, 0.50) under geometric mean, whereas minimum ties them
  assert.ok(rec.combineReciprocal(0.90, 0.50, "geometric") > rec.combineReciprocal(0.50, 0.50, "geometric"));
  assert.equal(rec.combineReciprocal(0.90, 0.50, "minimum"), rec.combineReciprocal(0.50, 0.50, "minimum"));
});

test("scoreCandidate handles cold-start and missing optional fields with bounded [0, 100] outputs", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const sparseViewer = { id: "v1", age: 27, gender: "male", looking_for: "everyone", interests: [], languages: [] };
  const sparseCand = { id: "c1", age: 28, gender: "female", looking_for: "everyone", interests: [], languages: [], created_at: "2026-12-27T00:00:00Z" };

  const res = rec.scoreCandidate(sparseViewer, sparseCand, { now });
  assert.ok(Number.isInteger(res.compatibility_score) && res.compatibility_score >= 0 && res.compatibility_score <= 100);
  assert.equal(res.recommendation_version, "content-v1");
  assert.ok(res.recommendation_reasons.length >= 1);
  assert.match(res.recommendation_reasons[0], /new profile|matches your discovery preferences/i);

  // Completely empty objects never throw or produce NaN
  const emptyRes = rec.scoreCandidate({}, {}, { now });
  assert.equal(emptyRes.compatibility_score, 50);
  assert.ok(Number.isFinite(emptyRes.rank_score));
});

test("high-compatibility offline candidate outranks low-compatibility online candidate (vs online/recency baseline)", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const viewer = {
    id: "viewer", age: 28, gender: "male", looking_for: "female", city: "Colombo",
    interests: ["Photography", "Hiking", "Coffee", "Travel"],
    languages: ["en", "si"], relationship_intention: "long_term",
    preferences: { min_age: 24, max_age: 32, city: "Colombo" },
  };
  const strongOffline = {
    id: "strong-offline", age: 27, gender: "female", looking_for: "male", city: "Colombo",
    interests: ["Photography", "Hiking", "Coffee", "Travel"],
    languages: ["en", "si"], relationship_intention: "long_term",
    is_online: false, created_at: "2025-01-01T00:00:00Z",
    preferences: { min_age: 25, max_age: 33, city: "Colombo" },
  };
  const weakOnlineNew = {
    id: "weak-online-new", age: 31, gender: "female", looking_for: "male", city: "Kandy",
    interests: ["Chess", "Surfing"],
    languages: ["fr"], relationship_intention: "short_term",
    is_online: true, created_at: "2026-12-28T10:00:00Z",
    preferences: { min_age: 22, max_age: 35 },
  };

  const ranked = rec.rankAndPaginateCandidates(viewer, [weakOnlineNew, strongOffline], { limit: 10, now });
  assert.equal(ranked.items[0].id, "strong-offline", "compatibility dominates online status and recency");
  assert.ok(ranked.items[0].compatibility_score > ranked.items[1].compatibility_score + 30);
  assert.ok(ranked.items[0].recommendation_reasons.some((r) => /photography/i.test(r)));
  assert.ok(ranked.items[0].recommendation_reasons.some((r) => /long-term/i.test(r)));
  assert.ok(ranked.items[0].recommendation_reasons.some((r) => /language/i.test(r)));
});

test("explanations respect show_city=false privacy setting and never leak private preferences", () => {
  const viewer = {
    id: "v1", age: 28, city: "Colombo", interests: ["Music"], languages: ["en"], relationship_intention: "long_term",
  };
  const cand = {
    id: "c1", age: 28, city: "Colombo", interests: ["Music"], languages: ["en"], relationship_intention: "long_term",
    privacy_settings: { show_city: false, show_online_status: false },
    preferences: { min_age: 26, max_age: 30, city: "SecretPrefCity" },
    is_online: true,
  };
  const res = rec.scoreCandidate(viewer, cand, { now: new Date("2026-12-28T12:00:00Z") });
  const joined = res.recommendation_reasons.join(" ");
  assert.doesNotMatch(joined, /Colombo/i, "hidden city must not appear in explanation");
  assert.doesNotMatch(joined, /SecretPrefCity|26|30/i, "private preferences must never leak in explanation");
});

test("ranking is deterministic and cursor pagination walks every item once with no duplicates or skips", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const viewer = { id: "v_det", age: 28, interests: ["Hiking", "Music"], languages: ["en"], relationship_intention: "long_term" };
  const candidates = Array.from({ length: 7 }, (_, i) => ({
    id: `cand_${i}`,
    age: 25 + i,
    interests: i % 2 === 0 ? ["Hiking", "Music"] : ["Art"],
    languages: ["en"],
    relationship_intention: "long_term",
    // Use JS Date objects with sub-second milliseconds (matching node-postgres TIMESTAMPTZ rows)
    created_at: new Date(`2026-12-0${i + 1}T10:15:30.${123 + i * 77}Z`),
  }));

  const full1 = rec.rankAndPaginateCandidates(viewer, candidates, { limit: 20, now });
  const full2 = rec.rankAndPaginateCandidates(viewer, [...candidates].reverse(), { limit: 20, now });
  assert.deepEqual(full1.items.map((x) => x.id), full2.items.map((x) => x.id), "deterministic regardless of input order");

  // Walk with limit=2 via cursors
  const seen = [];
  let cursor = null;
  for (let guard = 0; guard < 10; guard++) {
    const page = rec.rankAndPaginateCandidates(viewer, candidates, { limit: 2, cursor, now });
    seen.push(...page.items.map((x) => x.id));
    if (!page.has_more) {
      assert.equal(page.next_cursor, null);
      break;
    }
    assert.ok(page.next_cursor);
    cursor = rec.decodeCursor(page.next_cursor);
    assert.ok(!cursor.error);
  }
  assert.deepEqual(seen, full1.items.map((x) => x.id), "paginated walk matches full ranking exactly");

  // Malformed cursors rejected
  assert.ok(rec.decodeCursor("not-valid-base64!!!").error);
  assert.ok(rec.decodeCursor(Buffer.from(JSON.stringify({ v: "old" })).toString("base64url")).error);
});
