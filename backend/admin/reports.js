// Reading and closing member reports. Demo reports are left out everywhere.

const db = require("../db");
const { effectiveStatus } = require("../eligibility");
const { computeAccountRisk } = require("../safety/riskEngine");
const { buildAuthorizedTriageSummary } = require("../safety/triage");
const { record } = require("./audit");
const { verifyStepUpTotp } = require("./session");

const OUTCOMES = ["no_action", "action_taken"];
const CASE_STATUSES = new Set(["open", "in_review", "escalated"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getEvidenceRetentionDays() {
  const n = parseInt(process.env.EVIDENCE_RETENTION_DAYS, 10);
  return Number.isFinite(n) && n >= 1 && n <= 3650 ? n : 90;
}

async function list({ closed, limit, offset }) {
  const which = `is_demo = false AND reviewed_at IS ${closed ? "NOT NULL" : "NULL"}`;
  const order = closed
    ? "r.reviewed_at DESC, r.id"
    : "(r.reason = 'underage') DESC, CASE r.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, r.created_at, r.id";
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT r.id, r.reason, r.severity, r.case_status, r.assigned_to, assignee.email AS assignee_email,
              r.created_at, r.reviewed_at, r.outcome,
              json_build_object('id', r.reported_id, 'name', p.name, 'status', p.status) AS reported,
              r.message_id IS NOT NULL AS has_message, r.private_photo_id IS NOT NULL AS has_photo
       FROM (SELECT * FROM user_reports WHERE ${which}) r
       LEFT JOIN profiles p ON p.id = r.reported_id
       LEFT JOIN admin_users assignee ON assignee.id = r.assigned_to
       ORDER BY ${order} LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
    db.query(`SELECT count(*)::int AS total FROM user_reports WHERE ${which}`),
  ]);
  return { reports: rows.rows, total: count.rows[0].total };
}

async function find(id) {
  if (!UUID.test(id)) return null;
  return (await db.query(
    `SELECT r.*, a.email AS reviewer, assignee.email AS assignee_email,
            json_build_object('id', r.reported_id, 'name', p.name, 'status', p.status, 'suspended_until', p.suspended_until) AS reported,
            json_build_object('id', r.reporter_id, 'name', q.name, 'status', q.status) AS reporter,
            f.id IS NOT NULL AS photo_stored,
            (f.deleted_at IS NOT NULL AND r.reviewed_at IS NULL AND NOT EXISTS (
              SELECT 1 FROM user_reports o WHERE o.private_photo_id = f.id AND o.id <> r.id AND o.reviewed_at IS NULL
            )) AS photo_deleted_when_closed
     FROM user_reports r
     LEFT JOIN profiles p ON p.id = r.reported_id
     LEFT JOIN profiles q ON q.id = r.reporter_id
     LEFT JOIN private_photos f ON f.id = r.private_photo_id
     LEFT JOIN admin_users a ON a.id = r.reviewed_by
     LEFT JOIN admin_users assignee ON assignee.id = r.assigned_to
     WHERE r.id = $1 AND r.is_demo = false`,
    [id]
  )).rows[0] ?? null;
}

// What staff may read of a reported message. A sealed one is ciphertext, and the body of a photo message
// holds the photo's address or key, so neither body is sent.
function messageForStaff(message) {
  if (!message) return null;
  const sealed = message.encrypted === true && message.opened !== true;
  return { kind: message.kind, text: sealed || message.kind !== "text" ? null : message.body, sealed, created_at: message.created_at };
}

// A suspension whose end has passed is over, whatever the row still says.
function withCurrentStatus(person) {
  const status = person.status && effectiveStatus(person);
  const until = status === "suspended" && person.suspended_until;
  return { ...person, status, suspended_until: until ? new Date(until).toISOString() : null };
}

// What staff did to this member's account before, whichever report led to it. Newest first.
const accountHistory = async (memberId) => (await db.query(
  `SELECT e.action, e.created_at AS at, a.email AS by, e.note FROM audit_events e JOIN admin_users a ON a.id = e.staff_id
   WHERE e.target_id = $1 AND e.action IN ('member_suspended', 'member_banned', 'member_reinstated') ORDER BY e.id DESC`,
  [memberId]
)).rows;

const viewed = (action, report, staff) =>
  record(db.query, { staffId: staff.id, action, targetId: report.reported_id, reportId: report.id });

async function view(id, staff) {
  const r = await find(id);
  if (!r) return null;
  await viewed("report_viewed", r, staff);
  const msg = messageForStaff(r.evidence?.message);
  const riskSummary = await computeAccountRisk(r.reported_id);
  const triageSummary = buildAuthorizedTriageSummary({
    reason: r.reason,
    details: r.details,
    profileBio: r.evidence?.profile?.bio || "",
    openedMessageText: msg?.text ?? null,
    riskSummary,
  });
  return {
    id: r.id, reason: r.reason, severity: r.severity || triageSummary.severity,
    case_status: r.case_status || (r.reviewed_at ? "closed" : "open"),
    assigned_to: r.assigned_to || null, assignee_email: r.assignee_email || null,
    details: r.details, created_at: r.created_at,
    reported: withCurrentStatus(r.reported), reporter: r.reporter, history: await accountHistory(r.reported_id),
    profile_then: r.evidence?.profile ?? { name: r.reported?.name ?? "Purged", bio: null },
    message: msg,
    photo: r.private_photo_id && { stored: r.photo_stored, deleted_when_closed: r.photo_deleted_when_closed },
    risk_summary: riskSummary,
    triage_summary: triageSummary,
    evidence_expires_at: r.evidence_expires_at || null,
    evidence_purged_at: r.evidence_purged_at || null,
    reviewed_at: r.reviewed_at, reviewed_by: r.reviewer, outcome: r.outcome, review_note: r.review_note,
  };
}

async function viewPhoto(id, staff) {
  const r = await find(id);
  if (!r?.photo_stored) return null;
  const photo = (await db.query("SELECT content_type, data FROM private_photos WHERE id = $1", [r.private_photo_id])).rows[0] ?? null;
  if (!photo) return null;
  await viewed("photo_viewed", r, staff);
  return photo;
}

async function listAuditEvents({ limit = 50, offset = 0, action = null, targetId = null }) {
  const clauses = [];
  const params = [];
  if (action) {
    params.push(action);
    clauses.push(`e.action = $${params.length}`);
  }
  if (targetId) {
    params.push(targetId);
    clauses.push(`e.target_id = $${params.length}`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT e.id, e.action, e.target_id, e.report_id, e.note, e.created_at,
              a.email AS staff_email, a.role AS staff_role
       FROM audit_events e
       JOIN admin_users a ON a.id = e.staff_id
       ${where}
       ORDER BY e.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    ),
    db.query(`SELECT count(*)::int AS total FROM audit_events e ${where}`, params),
  ]);
  return { events: rows.rows, total: count.rows[0].total };
}

/** Assigns an open report to the acting staff member and/or updates case_status. */
async function assign(id, staff, { caseStatus = "in_review", assignToSelf = true } = {}) {
  if (!CASE_STATUSES.has(caseStatus)) return "invalid";
  if (!(await find(id))) return "missing";
  return db.withTransaction(async (q) => {
    const updated = (
      await q(
        `UPDATE user_reports
         SET case_status = $2,
             assigned_to = CASE WHEN $3::boolean THEN $4::uuid ELSE assigned_to END,
             assigned_at = CASE WHEN $3::boolean THEN NOW() ELSE assigned_at END
         WHERE id = $1 AND reviewed_at IS NULL
         RETURNING reported_id, case_status, assigned_to`,
        [id, caseStatus, !!assignToSelf, staff.id]
      )
    ).rows[0];
    if (!updated) return "closed";
    await record(q, {
      staffId: staff.id,
      action: "report_assigned",
      targetId: updated.reported_id,
      reportId: id,
      note: `case_status=${updated.case_status}${assignToSelf ? " (claimed)" : ""}`,
    });
    return "ok";
  });
}

/** Closes an open report. Returns "ok", "closed" (somebody already did) or "missing". */
async function resolve(id, staff, { outcome, note }) {
  if (!(await find(id))) return "missing";
  const retentionDays = getEvidenceRetentionDays();
  return db.withTransaction(async (q) => {
    const closed = (await q(
      `UPDATE user_reports
       SET reviewed_at = now(), reviewed_by = $2, outcome = $3, review_note = $4,
           case_status = 'closed',
           evidence_expires_at = COALESCE(evidence_expires_at, now() + ($5 || ' days')::interval)
       WHERE id = $1 AND reviewed_at IS NULL RETURNING reported_id`,
      [id, staff.id, outcome, note || null, String(retentionDays)]
    )).rows[0];
    if (!closed) return "closed";
    await record(q, {
      staffId: staff.id, action: "report_closed", targetId: closed.reported_id, reportId: id, note: note ? `${outcome}: ${note}` : outcome,
    });
    return "ok";
  });
}

/** Admin-only evidence retention purge for closed reports (requires TOTP step-up). */
async function purgeEvidence(id, staff, { code, note = "" }) {
  const report = await find(id);
  if (!report) return "missing";
  if (!report.reviewed_at) return "still_open";
  const outcome = await db.withTransaction(async (q) => {
    const okTotp = await verifyStepUpTotp(q, staff.id, code);
    if (!okTotp) return "step_up_required";
    await q(
      `UPDATE user_reports
       SET evidence = jsonb_build_object('purged', true, 'purged_at', NOW()),
           evidence_purged_at = NOW(),
           private_photo_id = NULL
       WHERE id = $1`,
      [id]
    );
    await record(q, {
      staffId: staff.id,
      action: "evidence_purged",
      targetId: report.reported_id,
      reportId: id,
      note: note || "Closed report evidence purged per retention workflow",
    });
    return "ok";
  });
  if (outcome === "step_up_required") {
    await record(db.query, { staffId: staff.id, action: "step_up_failed", targetId: report.reported_id, reportId: id, note: "purge_evidence" });
  }
  return outcome;
}

module.exports = { OUTCOMES, find, list, assign, resolve, purgeEvidence, view, viewPhoto, listAuditEvents };
