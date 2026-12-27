// The record of what staff did. Callers write it BEFORE showing evidence, and inside the same
// transaction as any change, so nothing happens unrecorded.

function record(query, { staffId, action, targetId = null, reportId = null, note = null }) {
  return query(
    "INSERT INTO audit_events (staff_id, action, target_id, report_id, note) VALUES ($1, $2, $3, $4, $5)",
    [staffId, action, targetId, reportId, note]
  );
}

module.exports = { record };
