const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const eligibility = require("./eligibility");
const { parseFilters } = require("./discoveryFields");
const { visibleTo } = require("./demoAudience");
const { canConnect } = require("./memberSafety");
const { publicKeysSql } = require("./encryptionKeys");
const {
  decodeCursor,
  rankAndPaginateCandidates,
  scoreCandidate,
  RECOMMENDATION_VERSION,
} = require("./recommendations");
const {
  validateClientEventBatch,
  recordClientImpressions,
} = require("./recommendationEvents");

const router = express.Router();

const recEventLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: parseInt(process.env.REC_EVENT_RATE_LIMIT, 10) || 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${req.user?.id || ""}|${req.ip}`,
  message: { error: "Too many recommendation event requests.", code: "rate_limited" },
});

// What another member may see of a profile. A WHITELIST: any column a query selects that is not
// listed here (location, email, password hash, birthdate, private preferences, account internals, ...)
// is dropped before the response is sent, so adding a column to a query can never leak it by accident.
const PUBLIC_PROFILE_FIELDS = [
  "id", "name", "gender", "looking_for", "bio", "height_cm",
  "interests", "photos", "is_online", "match_percent", "swipe_message",
  "age", "city", "languages", "relationship_intention",
  "public_keys", "swipe_message_encrypted",
  "compatibility_score", "shared_interests", "recommendation_reasons", "recommendation_version",
];

function toPublicProfile(row) {
  if (!row) return row;
  const privacy = row.privacy_settings && typeof row.privacy_settings === "object" ? row.privacy_settings : {};
  const out = {};
  for (const key of PUBLIC_PROFILE_FIELDS) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  if (privacy.show_city === false) delete out.city;
  if (privacy.show_online_status === false && "is_online" in out) out.is_online = false;
  return out;
}

const VISIBLE_TO_VIEWER = visibleTo("$1", "p");
const PROFILE_FIELDS = `p.id, p.name, p.gender, p.looking_for, p.bio, p.height_cm,
  p.interests, p.photos, p.is_online, p.city, p.languages, p.relationship_intention,
  p.privacy_settings, p.created_at, ${publicKeysSql("p.id")} AS public_keys`;
const AGE_YEARS = `EXTRACT(YEAR FROM age((now() AT TIME ZONE 'UTC')::date, p.birthdate))::int`;
const CANDIDATE_POOL_CAP = 250;

// Fetch discovery profiles using hard safety/reciprocal filters + content-based reciprocal ranking
router.get("/discovery", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const userId = req.user.id;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  const paginate = req.query.paginate === "1" || req.query.paginate === "true";

  const cursor = decodeCursor(req.query.cursor);
  if (cursor && cursor.error) {
    return res.status(400).json({ code: "invalid_cursor", error: cursor.error });
  }

  try {
    // 1. Fetch viewer's own profile & saved discovery preferences
    const userResult = await db.query(
      `SELECT p.id, p.gender, p.looking_for, p.interests, p.languages, p.relationship_intention,
              p.city, ${AGE_YEARS} AS age,
              f.min_age, f.max_age, f.city AS pref_city, f.language AS pref_language,
              f.relationship_intention AS pref_intention
       FROM profiles p
       LEFT JOIN user_preferences f ON f.user_id = p.id
       WHERE p.id = $1`,
      [userId]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: "User preferences not found" });
    }

    const viewerRow = userResult.rows[0];
    const savedPrefs = {
      min_age: viewerRow.min_age,
      max_age: viewerRow.max_age,
      city: viewerRow.pref_city,
      language: viewerRow.pref_language,
      relationship_intention: viewerRow.pref_intention,
    };
    const { filters, error } = parseFilters(req.query, req.account.is_demo ? {} : savedPrefs, true);
    if (error) return res.status(400).json({ code: "invalid_preferences", error });

    const targetGender = viewerRow.looking_for === "everyone" ? null : viewerRow.looking_for;
    const viewerGender = viewerRow.gender ?? null;
    const viewerAge = Number.isInteger(viewerRow.age) ? viewerRow.age : null;

    // 2. Candidate generation: enforce ALL safety, eligibility, demo-isolation, swipe/match
    // exclusion, and mandatory reciprocal compatibility constraints in SQL.
    const candidateQuery = `
      SELECT
        ${PROFILE_FIELDS}, ${AGE_YEARS} AS age,
        cf.min_age AS cand_pref_min_age,
        cf.max_age AS cand_pref_max_age,
        cf.city AS cand_pref_city,
        cf.language AS cand_pref_language,
        cf.relationship_intention AS cand_pref_intention,
        (SELECT message FROM swipes WHERE swiper_id = p.id AND swipee_id = $1) AS swipe_message,
        (SELECT encrypted FROM swipes WHERE swiper_id = p.id AND swipee_id = $1) AS swipe_message_encrypted
      FROM profiles p
      LEFT JOIN user_preferences cf ON cf.user_id = p.id
      WHERE p.id != $1
        AND ($2::text IS NULL OR p.gender = $2)
        AND (p.looking_for IS NULL OR p.looking_for = 'everyone' OR $9::text IS NULL OR p.looking_for = $9)
        AND ${VISIBLE_TO_VIEWER}
        AND ${canConnect("$1", "p.id")}
        AND NOT EXISTS (SELECT 1 FROM user_mutes um WHERE um.muter_id = $1 AND um.muted_id = p.id)
        AND ${eligibility.candidateSql("p")}
        AND COALESCE((p.privacy_settings->>'discoverable')::boolean, true) = true
        AND ($4::int IS NULL OR ${AGE_YEARS} >= $4)
        AND ($5::int IS NULL OR ${AGE_YEARS} <= $5)
        AND ($10::int IS NULL OR cf.min_age IS NULL OR $10 >= cf.min_age)
        AND ($10::int IS NULL OR cf.max_age IS NULL OR $10 <= cf.max_age)
        AND ($6::text IS NULL OR lower(p.city) = lower($6))
        AND ($7::text IS NULL OR $7 = ANY(p.languages))
        AND ($8::text IS NULL OR p.relationship_intention = $8)
        AND p.id NOT IN (
          SELECT swipee_id FROM swipes WHERE swiper_id = $1
        )
        AND NOT EXISTS (
          SELECT 1 FROM matches am
          WHERE am.ended_at IS NULL
            AND ((am.user_a = $1 AND am.user_b = p.id) OR (am.user_a = p.id AND am.user_b = $1))
        )
      ORDER BY p.created_at DESC, p.id ASC
      LIMIT $3;
    `;

    const result = await db.query(candidateQuery, [
      userId,
      targetGender,
      CANDIDATE_POOL_CAP,
      filters.min_age,
      filters.max_age,
      filters.city,
      filters.language,
      filters.relationship_intention,
      viewerGender,
      viewerAge,
    ]);

    const viewerForScoring = {
      id: viewerRow.id,
      gender: viewerRow.gender,
      looking_for: viewerRow.looking_for,
      interests: viewerRow.interests,
      languages: viewerRow.languages,
      relationship_intention: viewerRow.relationship_intention,
      city: viewerRow.city,
      age: viewerAge,
      preferences: filters,
    };

    const candidatesForScoring = result.rows.map((row) => ({
      ...row,
      preferences: {
        min_age: row.cand_pref_min_age,
        max_age: row.cand_pref_max_age,
        city: row.cand_pref_city,
        language: row.cand_pref_language,
        relationship_intention: row.cand_pref_intention,
      },
    }));

    const ranked = rankAndPaginateCandidates(viewerForScoring, candidatesForScoring, {
      limit,
      cursor,
      includeDiversity: !req.account.is_demo,
    });

    const sanitized = ranked.items.map(toPublicProfile);

    res.set("X-Recommendation-Version", ranked.recommendation_version);
    res.set("X-Has-More", String(ranked.has_more));
    if (ranked.next_cursor) res.set("X-Next-Cursor", ranked.next_cursor);

    if (paginate) {
      return res.status(200).json({
        items: sanitized,
        next_cursor: ranked.next_cursor,
        has_more: ranked.has_more,
        recommendation_version: ranked.recommendation_version,
      });
    }
    return res.status(200).json(sanitized);
  } catch (err) {
    logger.error("fetch discovery failed", err);
    res.status(500).json({ error: "Internal server error fetching discovery profiles" });
  }
});

// Route: Get profiles who liked the current user (scored consistently with the recommendation engine)
router.get("/likes-you", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const userId = req.user.id;

  try {
    const viewerRes = await db.query(
      `SELECT p.id, p.gender, p.looking_for, p.interests, p.languages, p.relationship_intention,
              p.city, ${AGE_YEARS} AS age,
              f.min_age, f.max_age, f.city AS pref_city, f.language AS pref_language,
              f.relationship_intention AS pref_intention
       FROM profiles p LEFT JOIN user_preferences f ON f.user_id = p.id WHERE p.id = $1`,
      [userId]
    );
    const viewerRow = viewerRes.rows[0];

    const result = await db.query(
      `SELECT
        ${PROFILE_FIELDS}, ${AGE_YEARS} AS age,
        cf.min_age AS cand_pref_min_age, cf.max_age AS cand_pref_max_age,
        cf.city AS cand_pref_city
      FROM profiles p
      INNER JOIN swipes s ON s.swiper_id = p.id
      LEFT JOIN user_preferences cf ON cf.user_id = p.id
      WHERE s.swipee_id = $1
        AND (s.direction = 'like' OR s.direction = 'super')
        AND ${VISIBLE_TO_VIEWER}
        AND ${canConnect("$1", "p.id")}
        AND NOT EXISTS (SELECT 1 FROM user_mutes um WHERE um.muter_id = $1 AND um.muted_id = p.id)
        AND ${eligibility.candidateSql("p")}
        AND p.id NOT IN (
          SELECT swipee_id FROM swipes WHERE swiper_id = $1
        )
      ORDER BY s.created_at DESC
      LIMIT 100`,
      [userId]
    );

    const viewer = viewerRow
      ? {
          id: viewerRow.id,
          gender: viewerRow.gender,
          looking_for: viewerRow.looking_for,
          interests: viewerRow.interests,
          languages: viewerRow.languages,
          relationship_intention: viewerRow.relationship_intention,
          city: viewerRow.city,
          age: viewerRow.age,
          preferences: {
            min_age: viewerRow.min_age,
            max_age: viewerRow.max_age,
            city: viewerRow.pref_city,
          },
        }
      : { id: userId };

    const scored = result.rows.map((row) => {
      const meta = scoreCandidate(
        viewer,
        {
          ...row,
          preferences: {
            min_age: row.cand_pref_min_age,
            max_age: row.cand_pref_max_age,
            city: row.cand_pref_city,
          },
        },
        { includeDiversity: false }
      );
      return toPublicProfile({
        ...row,
        match_percent: meta.compatibility_score,
        compatibility_score: meta.compatibility_score,
        shared_interests: meta.shared_interests,
        recommendation_reasons: meta.recommendation_reasons,
        recommendation_version: RECOMMENDATION_VERSION,
      });
    });

    res.status(200).json(scored);
  } catch (err) {
    logger.error("fetch likes-you failed", err);
    res.status(500).json({ error: "Internal server error fetching likes-you profiles" });
  }
});

// Route: Record minimal, consent-aware candidate impression events (UPG-03).
// Only `impression` events are accepted from clients; outcomes (like/pass/super/match/block/unmatch)
// are recorded authoritatively by backend endpoints. Private chat contents are strictly rejected.
router.post("/recommendation-events", authenticateToken, eligibility.requireEligible, recEventLimiter, async (req, res) => {
  const actorId = req.user.id;
  const parsed = validateClientEventBatch(req.body, actorId);
  if (parsed.error) return res.status(400).json({ code: "invalid_event", error: parsed.error });

  try {
    const actor = (await db.query("SELECT is_demo, privacy_settings FROM profiles WHERE id = $1", [actorId])).rows[0];
    if (!actor) return res.status(404).json({ error: "Account not found" });

    const summary = await recordClientImpressions({
      actorId,
      isDemo: Boolean(actor.is_demo || req.account?.is_demo),
      privacySettings: actor.privacy_settings,
      events: parsed.events,
    });
    res.status(202).json(summary);
  } catch (err) {
    logger.error("record recommendation impressions failed", err);
    res.status(500).json({ error: "Could not record recommendation events." });
  }
});

router.toPublicProfile = toPublicProfile;
router.PUBLIC_PROFILE_FIELDS = PUBLIC_PROFILE_FIELDS;
router.AGE_YEARS = AGE_YEARS;
module.exports = router;
