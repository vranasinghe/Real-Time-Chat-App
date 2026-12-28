// AI writing help: three bios for the member's own profile, three openers for a match.
// Chat messages are never read here. What goes to the provider is decided in writing.js.

const express = require("express");
const config = require("../config");
const db = require("../db");
const logger = require("../logger");
const { authenticateToken } = require("../auth");
const eligibility = require("../eligibility");
const { findMatch } = require("../memberSafety");
const allowance = require("./allowance");
const writing = require("./writing");

const router = express.Router();
const MAX_INTERESTS = 15;
const LIMIT_MESSAGES = {
  member_limit: "You have used today's AI suggestions. Try again tomorrow.",
  app_limit: "AI suggestions are used up for today. Try again tomorrow.",
};
const fail = (res, status, code, error) => res.status(status).json({ error, code });

router.get("/status", authenticateToken, (req, res) => res.json({ enabled: config.ai.enabled }));

function requireAi(req, res, next) {
  if (!config.ai.enabled) return fail(res, 503, "ai_off", "AI suggestions are not available.");
  next();
}

/** Counts the request, runs `ask` and answers with its suggestions. */
async function suggest(req, res, ask) {
  const verdict = await allowance.take(req.user.id);
  if (verdict !== "ok") return fail(res, 429, "ai_limit", LIMIT_MESSAGES[verdict]);
  res.json({ suggestions: await ask() });
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err.code === "ai_failed") return fail(res, 502, "ai_failed", "We could not write suggestions right now. Please try again.");
    logger.error("AI suggestions failed", err);
    fail(res, 500, "server_error", "Could not write suggestions.");
  }
};

const text = (value, max) => (typeof value === "string" && value.trim().length <= max ? value.trim() : null);

// Used during sign-up too, so it needs an adult account but not a finished profile.
router.post("/bio", authenticateToken, eligibility.requireAdult, requireAi, handle(async (req, res) => {
  const { answers: given, bio: givenBio = "" } = req.body ?? {};
  const answers = Array.isArray(given) && given.length === 2 ? given.map((a) => text(a, 300)) : [null];
  const bio = text(givenBio, 1000);
  if (answers.includes(null) || bio === null || ![...answers, bio].some(Boolean)) {
    return fail(res, 400, "invalid_answers", "Answer at least one question, using up to 300 characters each.");
  }
  // Older app versions stored interests nobody chose, so during sign-up only confirmed ones are facts.
  const { interests } = (await db.query(
    `SELECT CASE WHEN profile_completed_at IS NOT NULL OR 'interests' = ANY(onboarding_done) THEN interests END AS interests
     FROM profiles WHERE id = $1`,
    [req.user.id]
  )).rows[0];
  await suggest(req, res, () => writing.bios({ answers, bio, interests: (interests ?? []).slice(0, MAX_INTERESTS) }));
}));

router.post("/icebreakers", authenticateToken, eligibility.requireEligible, requireAi, handle(async (req, res) => {
  const me = req.user.id;
  const matchId = req.body?.match_id;
  const match = typeof matchId === "string" ? await findMatch(db.query, matchId, me) : null;
  const people = match ? (await db.query(
    `SELECT p.id, p.interests, p.languages FROM profiles p WHERE p.id IN ($1, $2) AND ${eligibility.candidateSql("p")}`,
    [match.user_a, match.user_b]
  )).rows : [];
  if (people.length !== 2) return fail(res, 404, "not_found", "That conversation is unavailable.");
  const mine = people.find((p) => p.id === me);
  const theirs = people.find((p) => p.id !== me);
  const interests = (person) => (person.interests ?? []).slice(0, MAX_INTERESTS);
  await suggest(req, res, () => writing.openers({
    mine: interests(mine),
    theirs: interests(theirs),
    languages: (mine.languages ?? []).filter((l) => (theirs.languages ?? []).includes(l)),
  }));
}));

module.exports = { router };
