// UPG-07: Admin moderation queue, access-controlled member search, and appeal workflow.
// Demo data is excluded everywhere (`is_demo = false`).
// Every sensitive read/write writes an append-only audit_events record.

const db = require("../db");
const { changeStatus } = require("../accountStatus");
const { effectiveStatus } = require("../eligibility");
const { disconnectUser } = require("../realtime");
const { computeAccountRisk } = require("../safety/riskEngine");
const { record } = require("./audit");
const { verifyStepUpTotp } = require("./session");
const { enqueueNotification } = require("../notifications/service");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODERATION_DECISIONS = new Set(["approved", "quarantined", "removed"]);
const APPEAL_DECISIONS = new Set(["upheld", "overturned"]);

async function listModerationQueue({ status = "pending", limit = 30, offset = 0 }) {
  const allowedStatus = ["pending", "quarantined", "approved", "removed"].includes(status) ? status : "pending";
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT m.id, m.owner_id, p.name AS owner_name, p.status AS owner_status,
              m.content_type, m.content_ref_id, m.status, m.severity, m.reasons,
              m.created_at, m.reviewed_at, m.review_note, a.email AS reviewer_email
       FROM content_moderation_items m
       LEFT JOIN profiles p ON p.id = m.owner_id
       LEFT JOIN admin_users a ON a.id = m.reviewed_by
       WHERE m.is_demo = false AND m.status = $1
       ORDER BY CASE m.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                m.created_at ASC
       LIMIT $2 OFFSET $3`,
      [allowedStatus, limit, offset]
    ),
    db.query(
      "SELECT COUNT(*)::int AS total FROM content_moderation_items WHERE is_demo = false AND status = $1",
      [allowedStatus]
    ),
  ]);
  return { items: rows.rows, total: count.rows[0].total };
}

async function decideModerationItem(id, staff, { decision, note = "" }) {
  if (!UUID.test(id) || !MODERATION_DECISIONS.has(decision)) return "invalid";
  return db.withTransaction(async (q) => {
    const item = (
      await q(
        "SELECT * FROM content_moderation_items WHERE id = $1 AND is_demo = false FOR UPDATE",
        [id]
      )
    ).rows[0];
    if (!item) return "missing";

    await q(
      `UPDATE content_moderation_items
       SET status = $2, reviewed_by = $3, reviewed_at = NOW(), review_note = $4
       WHERE id = $1`,
      [id, decision, staff.id, note || null]
    );

    if (item.content_type === "profile_photo" && item.content_ref_id && UUID.test(item.content_ref_id)) {
      await q("UPDATE images SET moderation_status = $2 WHERE id = $1", [item.content_ref_id, decision]);
    } else if (item.content_type === "story_image" && item.content_ref_id && UUID.test(item.content_ref_id)) {
      await q("UPDATE ephemeral_media SET moderation_status = $2 WHERE id = $1", [item.content_ref_id, decision]);
    }

    await record(q, {
      staffId: staff.id,
      action: "moderation_decision",
      targetId: item.owner_id,
      note: `${item.content_type} ${item.id} -> ${decision}${note ? `: ${note}` : ""}`,
    });
    return "ok";
  });
}

async function searchMembers({ queryText, limit = 20, staff }) {
  const q = String(queryText || "").trim();
  if (q.length < 2 || q.length > 100) return { members: [] };
  const pattern = `%${q.replace(/[%_]/g, "\\$&")}%`;

  const { rows } = await db.query(
    `SELECT id, name, status, suspended_until, created_at,
            (email_verified_at IS NOT NULL) AS email_verified,
            (profile_completed_at IS NOT NULL) AS profile_completed
     FROM profiles
     WHERE is_demo = false AND (id = $1 OR name ILIKE $2 ESCAPE '\\')
     ORDER BY created_at DESC
     LIMIT $3`,
    [q, pattern, Math.min(Math.max(limit, 1), 50)]
  );

  await record(db.query, {
    staffId: staff.id,
    action: "member_searched",
    note: `query="${q.slice(0, 60)}" results=${rows.length}`,
  });

  const enriched = await Promise.all(
    rows.map(async (m) => {
      const risk = await computeAccountRisk(m.id);
      const openReports = (
        await db.query(
          "SELECT COUNT(*)::int AS n FROM user_reports WHERE reported_id = $1 AND is_demo = false AND reviewed_at IS NULL",
          [m.id]
        )
      ).rows[0]?.n ?? 0;
      return {
        id: m.id,
        name: m.name,
        status: effectiveStatus(m),
        suspended_until: m.suspended_until,
        created_at: m.created_at,
        email_verified: m.email_verified,
        profile_completed: m.profile_completed,
        open_reports: openReports,
        risk_summary: risk,
      };
    })
  );

  return { members: enriched };
}

async function listAppeals({ status = "open", limit = 30, offset = 0 }) {
  const allowedStatus = ["open", "upheld", "overturned"].includes(status) ? status : "open";
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT ap.id, ap.user_id, p.name AS user_name, p.status AS user_status, p.suspended_until,
              ap.target_type, ap.target_id, ap.reason, ap.status, ap.review_note,
              ap.created_at, ap.reviewed_at, a.email AS reviewer_email
       FROM safety_appeals ap
       LEFT JOIN profiles p ON p.id = ap.user_id
       LEFT JOIN admin_users a ON a.id = ap.reviewed_by
       WHERE ap.is_demo = false AND ap.status = $1
       ORDER BY ap.created_at ASC
       LIMIT $2 OFFSET $3`,
      [allowedStatus, limit, offset]
    ),
    db.query("SELECT COUNT(*)::int AS total FROM safety_appeals WHERE is_demo = false AND status = $1", [allowedStatus]),
  ]);
  return { appeals: rows.rows, total: count.rows[0].total };
}

/**
 * Decides a member appeal.
 * Overturning an account suspension/ban requires admin role + fresh TOTP step-up verification.
 */
async function decideAppeal(io, id, staff, { decision, note = "", code = null }) {
  if (!UUID.test(id) || !APPEAL_DECISIONS.has(decision)) return "invalid";
  let disconnected = null;

  const outcome = await db.withTransaction(async (q) => {
    const appeal = (
      await q("SELECT * FROM safety_appeals WHERE id = $1 AND is_demo = false FOR UPDATE", [id])
    ).rows[0];
    if (!appeal) return "missing";
    if (appeal.status !== "open") return "closed";

    const overturningAccount = decision === "overturned" && appeal.target_type === "account_status";
    if (overturningAccount) {
      if (staff.role !== "admin") return "forbidden";
      const okTotp = await verifyStepUpTotp(q, staff.id, code);
      if (!okTotp) return "step_up_required";
      const profile = (await q("SELECT status, suspended_until FROM profiles WHERE id = $1 FOR UPDATE", [appeal.user_id])).rows[0];
      if (profile && ["suspended", "banned"].includes(effectiveStatus(profile))) {
        await changeStatus(q, appeal.user_id, "active", null);
        await record(q, {
          staffId: staff.id,
          action: "member_reinstated",
          targetId: appeal.user_id,
          note: `Appeal ${appeal.id} overturned${note ? `: ${note}` : ""}`,
        });
      }
    } else if (decision === "overturned" && appeal.target_type === "moderation_item" && appeal.target_id && UUID.test(appeal.target_id)) {
      const item = (await q("SELECT * FROM content_moderation_items WHERE id = $1 AND is_demo = false FOR UPDATE", [appeal.target_id])).rows[0];
      if (item) {
        await q("UPDATE content_moderation_items SET status = 'approved', reviewed_by = $2, reviewed_at = NOW(), review_note = $3 WHERE id = $1", [item.id, staff.id, note || "Overturned on appeal"]);
        if (item.content_type === "profile_photo" && item.content_ref_id && UUID.test(item.content_ref_id)) {
          await q("UPDATE images SET moderation_status = 'approved' WHERE id = $1", [item.content_ref_id]);
        } else if (item.content_type === "story_image" && item.content_ref_id && UUID.test(item.content_ref_id)) {
          await q("UPDATE ephemeral_media SET moderation_status = 'approved' WHERE id = $1", [item.content_ref_id]);
        }
      }
    }

    await q(
      `UPDATE safety_appeals SET status = $2, reviewed_by = $3, reviewed_at = NOW(), review_note = $4
       WHERE id = $1`,
      [id, decision, staff.id, note || null]
    );
    await record(q, {
      staffId: staff.id,
      action: "appeal_decided",
      targetId: appeal.user_id,
      note: `${decision} (${appeal.target_type})${note ? `: ${note}` : ""}`,
    });
    await enqueueNotification(q, {
      userId: appeal.user_id,
      type: "moderation_update",
      entityId: appeal.id,
      deepLink: "/profile/privacy-account",
      dedupeKey: `appeal:${appeal.id}:${decision}`,
      customCode: decision === "overturned" ? "appeal_overturned" : "appeal_upheld",
      metadata: { appeal_id: appeal.id },
    });
    disconnected = null;
    return "ok";
  });

  if (outcome === "step_up_required") {
    await record(db.query, { staffId: staff.id, action: "step_up_failed", note: `appeal:${id}` });
  }
  if (disconnected) disconnectUser(io, disconnected);
  return outcome;
}

module.exports = {
  listModerationQueue,
  decideModerationItem,
  searchMembers,
  listAppeals,
  decideAppeal,
};
