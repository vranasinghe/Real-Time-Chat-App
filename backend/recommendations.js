// Pure, independently testable content-based & reciprocal recommendation engine (UPG-02).
//
// Design principles:
//   - Heuristic preference/interest alignment (NOT a learned relationship-success probability).
//   - Zero double-counting across signals; weights renormalize over available optional signals.
//   - Reciprocal geometric mean prevents a high one-sided score from hiding a low reverse score.
//   - Safety & mandatory hard constraints are enforced upstream before scoring and NEVER overridden.
//   - Explanations use only public mutually-shared signals (never another member's private preferences).

const crypto = require("node:crypto");
const { INTENTIONS, LANGUAGES } = require("./discoveryFields");

const RECOMMENDATION_VERSION = "content-v1";

const DEFAULT_WEIGHTS = Object.freeze({
  interests: 0.40,
  relationship_intention: 0.20,
  languages: 0.15,
  preference_alignment: 0.25,
});

const ONLINE_BONUS_MAX = 0.03;      // Minor ranking signal (+3 pts max); never dominates compatibility
const DIVERSITY_JITTER_MAX = 0.02;  // Bounded deterministic daily jitter (±2 pts max)
const COLD_START_BOOST = 0.02;      // Small exploration nudge for brand-new accounts (< 7 days)
const COLD_START_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const LANGUAGE_NAMES = Object.freeze({
  si: "Sinhala",
  ta: "Tamil",
  en: "English",
  hi: "Hindi",
  fr: "French",
  es: "Spanish",
  ar: "Arabic",
});

const INTENTION_LABELS = Object.freeze({
  long_term: "a long-term relationship",
  short_term: "something casual",
  friendship: "friendship",
  figuring_out: "figuring things out",
});

// Symmetric pairwise compatibility matrix for relationship intentions.
const INTENTION_MATRIX = Object.freeze({
  long_term: { long_term: 1.0, figuring_out: 0.65, friendship: 0.30, short_term: 0.20 },
  short_term: { short_term: 1.0, figuring_out: 0.65, friendship: 0.50, long_term: 0.20 },
  friendship: { friendship: 1.0, figuring_out: 0.55, short_term: 0.50, long_term: 0.30 },
  figuring_out: { figuring_out: 1.0, long_term: 0.65, short_term: 0.65, friendship: 0.55 },
});

// ---- Pure Normalization & Set Helpers ----------------------------------------------------------

/** Normalizes and deduplicates an interest list while preserving clean display casing. */
function normalizeInterests(list) {
  if (!Array.isArray(list)) return { set: new Set(), displayByKey: new Map() };
  const set = new Set();
  const displayByKey = new Map();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const clean = item.trim().replace(/\s+/g, " ");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!set.has(key)) {
      set.add(key);
      displayByKey.set(key, clean);
    }
  }
  return { set, displayByKey };
}

/** Normalizes and deduplicates known language codes. */
function normalizeLanguages(list) {
  if (!Array.isArray(list)) return new Set();
  const out = new Set();
  for (const code of list) {
    if (typeof code === "string" && LANGUAGES.includes(code.trim().toLowerCase())) {
      out.add(code.trim().toLowerCase());
    }
  }
  return out;
}

function normalizeIntention(value) {
  return typeof value === "string" && INTENTIONS.includes(value) ? value : null;
}

function normalizeCity(value) {
  if (typeof value !== "string") return null;
  const clean = value.trim().replace(/\s+/g, " ");
  return clean ? clean.toLowerCase() : null;
}

/**
 * Pure Jaccard similarity: |A ∩ B| / |A ∪ B|.
 * Returns null when either set is empty so optional weights can renormalize cleanly.
 */
function jaccardSimilarity(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return null;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? null : intersection / union;
}

/**
 * Shared language compatibility in [0, 1], or null if either side has no languages recorded.
 * Sharing at least one common language provides a strong base (0.65) plus Jaccard overlap bonus.
 */
function languageCompatibility(langsA, langsB) {
  if (!langsA || !langsB || langsA.size === 0 || langsB.size === 0) return null;
  const shared = [];
  for (const code of langsA) {
    if (langsB.has(code)) shared.push(code);
  }
  if (shared.length === 0) return { score: 0, shared: [] };
  const union = langsA.size + langsB.size - shared.length;
  const jaccard = union > 0 ? shared.length / union : 0;
  return { score: Math.min(1, 0.65 + 0.35 * jaccard), shared };
}

/** Relationship intention alignment in [0, 1], or null if either side is unspecified/unknown. */
function intentionAlignment(intA, intB) {
  const a = normalizeIntention(intA);
  const b = normalizeIntention(intB);
  if (!a || !b) return null;
  return INTENTION_MATRIX[a]?.[b] ?? null;
}

/**
 * Directional non-redundant preference alignment: how well `candidate` fits `viewer`'s
 * age preference (or proximity), city preference/locality, and gender/profile signals.
 * Avoids double-counting interests, relationship_intention, or languages.
 */
function directionalPreferenceAlignment(viewer, candidate) {
  const parts = [];

  // 1. Age alignment (viewer's explicit min/max range, or gentle age proximity when unset)
  const vAge = typeof viewer?.age === "number" && Number.isFinite(viewer.age) ? viewer.age : null;
  const cAge = typeof candidate?.age === "number" && Number.isFinite(candidate.age) ? candidate.age : null;
  const prefMin = Number.isInteger(viewer?.preferences?.min_age) ? viewer.preferences.min_age : null;
  const prefMax = Number.isInteger(viewer?.preferences?.max_age) ? viewer.preferences.max_age : null;

  if (cAge !== null) {
    if (prefMin !== null || prefMax !== null) {
      const lo = prefMin ?? 18;
      const hi = prefMax ?? 99;
      if (cAge < lo || cAge > hi) {
        // Soft penalty if outside preference bounds (hard filter already enforces when active)
        const dist = cAge < lo ? lo - cAge : cAge - hi;
        parts.push({ weight: 0.5, value: Math.max(0, 0.4 - dist * 0.08) });
      } else {
        const mid = (lo + hi) / 2;
        const half = Math.max(1, (hi - lo) / 2);
        const closeness = 1 - Math.min(1, Math.abs(cAge - mid) / half) * 0.25;
        parts.push({ weight: 0.5, value: closeness });
      }
    } else if (vAge !== null) {
      const gap = Math.abs(vAge - cAge);
      parts.push({ weight: 0.5, value: Math.max(0.25, 1 - Math.min(gap, 20) / 28) });
    }
  }

  // 2. City alignment (viewer's preferred city or own city vs candidate's visible city)
  const targetCity = normalizeCity(viewer?.preferences?.city) || normalizeCity(viewer?.city);
  const candCity = candidate?.privacy_settings?.show_city === false ? null : normalizeCity(candidate?.city);
  if (targetCity && candCity) {
    parts.push({ weight: 0.35, value: targetCity === candCity ? 1.0 : 0.35 });
  }

  // 3. Gender-seeking explicit fit (already a hard constraint; distinguishes exact vs "everyone")
  if (viewer?.looking_for && candidate?.gender) {
    if (viewer.looking_for === "everyone") {
      parts.push({ weight: 0.15, value: 0.85 });
    } else {
      parts.push({ weight: 0.15, value: viewer.looking_for === candidate.gender ? 1.0 : 0.0 });
    }
  }

  if (parts.length === 0) return null;
  const totalW = parts.reduce((sum, p) => sum + p.weight, 0);
  return parts.reduce((sum, p) => sum + p.value * p.weight, 0) / totalW;
}

/**
 * Computes directional score `score(viewer -> candidate)` in [0, 1] by renormalizing
 * heuristic weights over the signals actually available for the pair.
 */
function directionalScore(viewer, candidate, sharedSignals, weights = DEFAULT_WEIGHTS) {
  const active = [];
  if (sharedSignals.interestJaccard !== null) {
    active.push({ weight: weights.interests, value: sharedSignals.interestJaccard });
  }
  if (sharedSignals.intentionScore !== null) {
    active.push({ weight: weights.relationship_intention, value: sharedSignals.intentionScore });
  }
  if (sharedSignals.languageScore !== null) {
    active.push({ weight: weights.languages, value: sharedSignals.languageScore });
  }
  const prefScore = directionalPreferenceAlignment(viewer, candidate);
  if (prefScore !== null) {
    active.push({ weight: weights.preference_alignment, value: prefScore });
  }
  if (active.length === 0) return 0.5; // Honest neutral cold-start baseline
  const totalW = active.reduce((sum, x) => sum + x.weight, 0);
  if (totalW <= 0) return 0.5;
  const raw = active.reduce((sum, x) => sum + x.value * x.weight, 0) / totalW;
  return Math.max(0, Math.min(1, raw));
}

/**
 * Combines directional scores using the selected reciprocal method:
 *   - geometric (default): sqrt(a * b) — strongly penalizes one-sided mismatches while staying smooth
 *   - arithmetic: (a + b) / 2
 *   - minimum: min(a, b)
 */
function combineReciprocal(scoreAB, scoreBA, method = "geometric") {
  const a = Math.max(0, Math.min(1, scoreAB));
  const b = Math.max(0, Math.min(1, scoreBA));
  if (method === "arithmetic") return (a + b) / 2;
  if (method === "minimum") return Math.min(a, b);
  return Math.sqrt(a * b);
}

/** Converts a Date, ISO string, or epoch ms to a finite epoch millisecond integer (0 if invalid). */
function toEpochMs(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

/** Deterministic daily jitter in [-DIVERSITY_JITTER_MAX, +DIVERSITY_JITTER_MAX] for bounded diversity. */
function deterministicDailyJitter(viewerId, candidateId, dayKey) {
  const hash = crypto.createHash("sha256").update(`${viewerId}:${candidateId}:${dayKey}`).digest();
  const unit = hash.readUInt32BE(0) / 0xffffffff; // [0, 1]
  return (unit * 2 - 1) * DIVERSITY_JITTER_MAX;
}

function formatList(items) {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/**
 * Generates truthful, non-leaky human-readable explanations strictly from public shared signals.
 * Never reveals the candidate's private preferences (min_age, max_age, saved filters).
 */
function buildReasons({ sharedInterests, viewerIntention, candIntention, intentionScore, sharedLanguages, sameCityName, isColdStart }) {
  const reasons = [];

  if (sharedInterests.length > 0) {
    const sample = sharedInterests.slice(0, 3).map((s) => s.toLowerCase());
    reasons.push(`You share interests in ${formatList(sample)}`);
  }

  if (intentionScore !== null && intentionScore >= 0.65) {
    if (viewerIntention === candIntention && INTENTION_LABELS[viewerIntention]) {
      reasons.push(`You're both looking for ${INTENTION_LABELS[viewerIntention]}`);
    } else {
      reasons.push("Your relationship preferences align");
    }
  }

  if (sharedLanguages.length > 0) {
    const names = sharedLanguages.slice(0, 2).map((code) => LANGUAGE_NAMES[code] || code);
    reasons.push(
      names.length === 1
        ? `You share a preferred language (${names[0]})`
        : `You share preferred languages (${formatList(names)})`
    );
  }

  if (sameCityName) {
    reasons.push(`Both based in ${sameCityName}`);
  }

  if (reasons.length === 0) {
    reasons.push(isColdStart ? "New profile matching your discovery filters" : "Matches your discovery preferences");
  }

  return reasons.slice(0, 3);
}

/**
 * Evaluates a single (viewer, candidate) pair and returns bounded scores, rank key, and explanations.
 */
function scoreCandidate(viewer, candidate, {
  now = new Date(),
  weights = DEFAULT_WEIGHTS,
  reciprocalMethod = "geometric",
  includeDiversity = true,
} = {}) {
  const vInt = normalizeInterests(viewer?.interests);
  const cInt = normalizeInterests(candidate?.interests);
  const interestJaccard = jaccardSimilarity(vInt.set, cInt.set);

  const sharedInterests = [];
  for (const key of vInt.set) {
    if (cInt.set.has(key)) sharedInterests.push(cInt.displayByKey.get(key) || vInt.displayByKey.get(key));
  }

  const vLang = normalizeLanguages(viewer?.languages);
  const cLang = normalizeLanguages(candidate?.languages);
  const langResult = languageCompatibility(vLang, cLang);

  const viewerIntention = normalizeIntention(viewer?.relationship_intention);
  const candIntention = normalizeIntention(candidate?.relationship_intention);
  const intentionScore = intentionAlignment(viewerIntention, candIntention);

  const sharedSignals = {
    interestJaccard,
    intentionScore,
    languageScore: langResult ? langResult.score : null,
  };

  const scoreAB = directionalScore(viewer, candidate, sharedSignals, weights);
  const scoreBA = directionalScore(candidate, viewer, sharedSignals, weights);
  const reciprocal = combineReciprocal(scoreAB, scoreBA, reciprocalMethod);

  // Minor online bonus (never dominates compatibility)
  const visibleOnline = Boolean(candidate?.is_online) && candidate?.privacy_settings?.show_online_status !== false;
  const onlineBonus = visibleOnline ? ONLINE_BONUS_MAX : 0;

  // Cold-start exploration boost for brand-new profiles
  const createdMs = candidate?.created_at ? toEpochMs(candidate.created_at) : 0;
  const isColdStart = createdMs > 0 && now.getTime() - createdMs < COLD_START_WINDOW_MS;
  const coldStartBonus = isColdStart ? COLD_START_BOOST : 0;

  // Bounded daily diversity jitter
  const dayKey = now.toISOString().slice(0, 10);
  const jitter = includeDiversity && viewer?.id && candidate?.id
    ? deterministicDailyJitter(viewer.id, candidate.id, dayKey)
    : 0;

  const compatibilityScore = Math.max(0, Math.min(100, Math.round(reciprocal * 100)));
  // Rank score keeps deterministic 6-decimal precision in [0, 1.1] for stable sorting & cursor pagination
  const rankScore = Math.round(Math.max(0, Math.min(1.1, reciprocal + onlineBonus + coldStartBonus + jitter)) * 1_000_000) / 1_000_000;

  const vCityNorm = normalizeCity(viewer?.city);
  const cCityVisible = candidate?.privacy_settings?.show_city === false ? null : candidate?.city;
  const sameCityName = vCityNorm && normalizeCity(cCityVisible) === vCityNorm ? String(cCityVisible).trim() : null;

  const reasons = buildReasons({
    sharedInterests,
    viewerIntention,
    candIntention,
    intentionScore,
    sharedLanguages: langResult ? langResult.shared : [],
    sameCityName,
    isColdStart,
  });

  return {
    compatibility_score: compatibilityScore,
    rank_score: rankScore,
    score_a_b: Math.round(scoreAB * 1000) / 1000,
    score_b_a: Math.round(scoreBA * 1000) / 1000,
    shared_interests: sharedInterests.slice(0, 5),
    recommendation_reasons: reasons,
    recommendation_version: RECOMMENDATION_VERSION,
  };
}

// ---- Deterministic Ranking & Cursor Pagination -------------------------------------------------

function compareRanked(a, b) {
  if (b.rank_score !== a.rank_score) return b.rank_score - a.rank_score;
  if (b.compatibility_score !== a.compatibility_score) return b.compatibility_score - a.compatibility_score;
  const ta = toEpochMs(a.created_at);
  const tb = toEpochMs(b.created_at);
  if (tb !== ta) return tb - ta;
  return String(a.id).localeCompare(String(b.id));
}

function encodeCursor(item) {
  const ts = toEpochMs(item.created_at);
  const payload = {
    v: RECOMMENDATION_VERSION,
    s: item.rank_score,
    c: item.compatibility_score,
    t: ts > 0 ? new Date(ts).toISOString() : "",
    id: String(item.id),
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    return { error: "Invalid pagination cursor." };
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.v !== RECOMMENDATION_VERSION ||
      typeof parsed.s !== "number" ||
      !Number.isFinite(parsed.s) ||
      typeof parsed.c !== "number" ||
      !Number.isInteger(parsed.c) ||
      typeof parsed.t !== "string" ||
      typeof parsed.id !== "string" ||
      !parsed.id
    ) {
      return { error: "Invalid pagination cursor." };
    }
    return {
      rank_score: parsed.s,
      compatibility_score: parsed.c,
      created_at: parsed.t || null,
      id: parsed.id,
    };
  } catch {
    return { error: "Invalid pagination cursor." };
  }
}

/**
 * Scores, deterministically sorts, and cursor-paginates a candidate array.
 * Returns { items, next_cursor, has_more, recommendation_version }.
 */
function rankAndPaginateCandidates(viewer, candidates, { limit = 20, cursor = null, now = new Date(), includeDiversity = true } = {}) {
  const scored = candidates.map((cand) => {
    const meta = scoreCandidate(viewer, cand, { now, includeDiversity });
    return {
      candidate: cand,
      rank_score: meta.rank_score,
      compatibility_score: meta.compatibility_score,
      created_at: cand.created_at ?? null,
      id: cand.id,
      meta,
    };
  });

  scored.sort(compareRanked);

  const afterCursor = cursor ? scored.filter((item) => compareRanked(item, cursor) > 0) : scored;
  const page = afterCursor.slice(0, limit);
  const hasMore = afterCursor.length > limit;
  const nextCursor = hasMore && page.length > 0 ? encodeCursor(page[page.length - 1]) : null;

  return {
    items: page.map(({ candidate, meta }) => ({
      ...candidate,
      match_percent: meta.compatibility_score,
      compatibility_score: meta.compatibility_score,
      shared_interests: meta.shared_interests,
      recommendation_reasons: meta.recommendation_reasons,
      recommendation_version: meta.recommendation_version,
    })),
    next_cursor: nextCursor,
    has_more: hasMore,
    recommendation_version: RECOMMENDATION_VERSION,
  };
}

module.exports = {
  RECOMMENDATION_VERSION,
  DEFAULT_WEIGHTS,
  ONLINE_BONUS_MAX,
  DIVERSITY_JITTER_MAX,
  normalizeInterests,
  normalizeLanguages,
  jaccardSimilarity,
  languageCompatibility,
  intentionAlignment,
  directionalPreferenceAlignment,
  directionalScore,
  combineReciprocal,
  scoreCandidate,
  compareRanked,
  encodeCursor,
  decodeCursor,
  rankAndPaginateCandidates,
};
