// Reading and closing member reports. Demo reports are left out everywhere.

const db = require("../db");
const { effectiveStatus } = require("../eligibility");
const { record } = require("./audit");

const OUTCOMES = ["no_action", "action_taken"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function list({ closed, limit, offset }) {
  const which = `is_demo = false AND reviewed_at IS ${closed ? "NOT NULL" : "NULL"}`;
  const order = closed ? "r.reviewed_at DESC, r.id" : "(r.reason = 'underage') DESC, r.created_at, r.id";
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT r.id, r.reason, r.created_at, r.reviewed_at, r.outcome,
              json_build_object('id', r.reported_id, 'name', p.name, 'status', p.status) AS reported,
              r.message_id IS NOT NULL AS has_message, r.private_photo_id IS NOT NULL AS has_photo
       FROM (SELECT * FROM user_reports WHERE ${which}) r LEFT JOIN profiles p ON p.id = r.reported_id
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
    `SELECT r.*, a.email AS reviewer,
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
  return {
    id: r.id, reason: r.reason, details: r.details, created_at: r.created_at,
    reported: withCurrentStatus(r.reported), reporter: r.reporter, history: await accountHistory(r.reported_id),
    profile_then: r.evidence.profile, message: messageForStaff(r.evidence.message),
    photo: r.private_photo_id && { stored: r.photo_stored, deleted_when_closed: r.photo_deleted_when_closed },
    reviewed_at: r.reviewed_at, reviewed_by: r.reviewer, outcome: r.outcome, review_note: r.review_note,
  };
}

async function viewPhoto(id, staff) {
  const r = await find(id);
  if (!r?.photo_stored) return null;
  await viewed("photo_viewed", r, staff);
  return (await db.query("SELECT content_type, data FROM private_photos WHERE id = $1", [r.private_photo_id])).rows[0] ?? null;
}

/** Closes an open report. Returns "ok", "closed" (somebody already did) or "missing". */
async function resolve(id, staff, { outcome, note }) {
  if (!(await find(id))) return "missing";
  return db.withTransaction(async (q) => {
    const closed = (await q(
      `UPDATE user_reports SET reviewed_at = now(), reviewed_by = $2, outcome = $3, review_note = $4
       WHERE id = $1 AND reviewed_at IS NULL RETURNING reported_id`,
      [id, staff.id, outcome, note || null]
    )).rows[0];
    if (!closed) return "closed";
    await record(q, {
      staffId: staff.id, action: "report_closed", targetId: closed.reported_id, reportId: id, note: note ? `${outcome}: ${note}` : outcome,
    });
    return "ok";
  });
}

module.exports = { OUTCOMES, find, list, resolve, view, viewPhoto };
