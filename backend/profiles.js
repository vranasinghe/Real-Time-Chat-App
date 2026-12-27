const express = require("express");
const db = require("./db");
const logger = require("./logger");
const { authenticateToken } = require("./auth");
const eligibility = require("./eligibility");
const { parseFilters } = require("./discoveryFields");

const { visibleTo } = require("./demoAudience");
const { canConnect } = require("./memberSafety");
const { publicKeysSql } = require("./encryptionKeys");

const router = express.Router();

// What another member may see of a profile. A WHITELIST: any column a query selects that is not
// listed here (location, email, password hash, account internals, ...) is dropped before the
// response is sent, so adding a column to a query can never leak it by accident.
//
// Raw coordinates (lat / lng) are private. They are never part of another member's profile. Real,
// consented distance (a rounded label computed on the server) comes with the discovery rewrite.
const PUBLIC_PROFILE_FIELDS = [
  "id", "name", "birthdate", "gender", "looking_for", "bio", "height_cm",
  "interests", "photos", "is_online", "match_percent", "swipe_message",
  "age", "city", "languages", "relationship_intention",
  "public_keys", "swipe_message_encrypted",
];

function toPublicProfile(row) {
  const out = {};
  for (const key of PUBLIC_PROFILE_FIELDS) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

const VISIBLE_TO_VIEWER = visibleTo("$1", "p");
const PROFILE_FIELDS = `p.id, p.name, p.birthdate, p.gender, p.looking_for, p.bio, p.height_cm,
  p.interests, p.photos, p.is_online, p.city, p.languages, p.relationship_intention, ${publicKeysSql("p.id")} AS public_keys`;
const AGE_YEARS = `EXTRACT(YEAR FROM age((now() AT TIME ZONE 'UTC')::date, p.birthdate))::int`;

// Fetch discovery profiles for swipe feed
router.get("/discovery", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const userId = req.user.id;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);

  try {
    // 1. Fetch user's preferences
    const userResult = await db.query(
      `SELECT p.looking_for, f.min_age, f.max_age, f.city, f.language, f.relationship_intention
       FROM profiles p LEFT JOIN user_preferences f ON f.user_id = p.id WHERE p.id = $1`,
      [userId]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: "User preferences not found" });
    }

    const { looking_for } = userResult.rows[0];
    const targetGender = looking_for === "everyone" ? null : looking_for;
    const { filters, error } = parseFilters(req.query, req.account.is_demo ? {} : userResult.rows[0], true);
    if (error) return res.status(400).json({ code: "invalid_preferences", error });

    // 2. Query matching discovery profiles
    const discoveryQuery = `
      SELECT 
        ${PROFILE_FIELDS}, ${AGE_YEARS} AS age,
        (SELECT message FROM swipes WHERE swiper_id = p.id AND swipee_id = $1) as swipe_message,
        (SELECT encrypted FROM swipes WHERE swiper_id = p.id AND swipee_id = $1) as swipe_message_encrypted,
        COALESCE(
          (
            SELECT LEAST(count(*)::integer * 20, 100)
            FROM unnest(p.interests) interest
            WHERE interest = ANY(
              SELECT unnest(interests) FROM profiles WHERE id = $1
            )
          ), 
          50
        ) as match_percent
      FROM profiles p
      WHERE p.id != $1
        AND ($2::text IS NULL OR p.gender = $2)
        AND ${VISIBLE_TO_VIEWER}
        AND ${canConnect("$1", "p.id")}
        AND ${eligibility.candidateSql("p")}
        AND ($4::int IS NULL OR ${AGE_YEARS} >= $4)
        AND ($5::int IS NULL OR ${AGE_YEARS} <= $5)
        AND ($6::text IS NULL OR lower(p.city) = lower($6))
        AND ($7::text IS NULL OR $7 = ANY(p.languages))
        AND ($8::text IS NULL OR p.relationship_intention = $8)
        AND p.id NOT IN (
          SELECT swipee_id FROM swipes WHERE swiper_id = $1
        )
      ORDER BY p.is_online DESC, p.created_at DESC, p.id
      LIMIT $3;
    `;

    const result = await db.query(discoveryQuery, [
      userId, targetGender, limit, filters.min_age, filters.max_age, filters.city, filters.language, filters.relationship_intention,
    ]);

    res.status(200).json(result.rows.map(toPublicProfile));
  } catch (err) {
    logger.error("fetch discovery failed", err);
    res.status(500).json({ error: "Internal server error fetching discovery profiles" });
  }
});

// Route: Get profiles who liked the current user
router.get("/likes-you", authenticateToken, eligibility.requireEligible, async (req, res) => {
  const userId = req.user.id;

  try {
    const result = await db.query(
      `SELECT 
        ${PROFILE_FIELDS}, ${AGE_YEARS} AS age,
        COALESCE(
          (
            SELECT LEAST(count(*)::integer * 20, 100)
            FROM unnest(p.interests) interest
            WHERE interest = ANY(
              SELECT unnest(interests) FROM profiles WHERE id = $1
            )
          ), 
          50
        ) as match_percent
      FROM profiles p
      INNER JOIN swipes s ON s.swiper_id = p.id
      WHERE s.swipee_id = $1
        AND (s.direction = 'like' OR s.direction = 'super')
        AND ${VISIBLE_TO_VIEWER}
        AND ${canConnect("$1", "p.id")}
        AND ${eligibility.candidateSql("p")}
        AND p.id NOT IN (
          SELECT swipee_id FROM swipes WHERE swiper_id = $1
        )
      ORDER BY s.created_at DESC
      LIMIT 100`,
      [userId]
    );

    res.status(200).json(result.rows.map(toPublicProfile));
  } catch (err) {
    logger.error("fetch likes-you failed", err);
    res.status(500).json({ error: "Internal server error fetching likes-you profiles" });
  }
});

router.toPublicProfile = toPublicProfile;
router.PUBLIC_PROFILE_FIELDS = PUBLIC_PROFILE_FIELDS;
module.exports = router;
