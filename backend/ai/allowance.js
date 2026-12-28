// How many AI requests a member, and the whole app, may make per day (UTC). Each one costs money.

const db = require("../db");
const config = require("../config");

const TODAY = "(now() AT TIME ZONE 'UTC')::date";

/** Counts one request. Returns "ok", or "member_limit" / "app_limit" without counting it. */
function take(userId) {
  const member = `member:${userId}`;
  return db.withTransaction(async (q) => {
    // One at a time, so requests that arrive together cannot pass the limit.
    await q("SELECT pg_advisory_xact_lock(hashtextextended('ai_usage', 0))");
    const rows = (await q(`SELECT scope, used FROM ai_usage WHERE day = ${TODAY} AND scope IN ('app', $1)`, [member])).rows;
    const used = (scope) => rows.find((r) => r.scope === scope)?.used ?? 0;
    if (used(member) >= config.ai.memberDailyLimit) return "member_limit";
    if (used("app") >= config.ai.dailyLimit) return "app_limit";
    await q(
      `INSERT INTO ai_usage (scope, day, used) VALUES ('app', ${TODAY}, 1), ($1, ${TODAY}, 1)
       ON CONFLICT (scope, day) DO UPDATE SET used = ai_usage.used + 1`,
      [member]
    );
    await q(`DELETE FROM ai_usage WHERE day < ${TODAY} - 7`);
    return "ok";
  });
}

module.exports = { take };
