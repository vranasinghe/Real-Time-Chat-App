// UPG-07: Explainable human-review triage assistant.
//
// Rules:
//  - Summarizes ONLY evidence the staff member is authorized to view (never unshared E2EE chat).
//  - Computes transparent priority severity and suggested categories.
//  - NEVER imposes permanent bans or account actions autonomously.

const { analyzeTextForScam } = require("./scamDetector");

function computeReportSeverity({ reason, riskLevel = "low", scamSeverity = "none", distinctReporters = 1 }) {
  if (reason === "underage") return "critical";
  if (
    reason === "harassment" &&
    (riskLevel === "high" || distinctReporters >= 2)
  ) {
    return "high";
  }
  if (
    reason === "scam" &&
    (scamSeverity === "high" || riskLevel === "high" || distinctReporters >= 2)
  ) {
    return "high";
  }
  if (riskLevel === "high" || distinctReporters >= 3) return "high";
  if (["harassment", "scam", "impersonation", "inappropriate"].includes(reason)) return "medium";
  return "low";
}

/**
 * Generates an explainable triage summary strictly from authorized report evidence & risk metadata.
 */
function buildAuthorizedTriageSummary({ reason, details = "", profileBio = "", openedMessageText = null, riskSummary = null }) {
  const bioScan = analyzeTextForScam(profileBio);
  const msgScan = openedMessageText ? analyzeTextForScam(openedMessageText) : { suspicious: false, severity: "none", reasons: [] };

  const scamSeverity =
    msgScan.severity === "high" || bioScan.severity === "high"
      ? "high"
      : msgScan.severity === "medium" || bioScan.severity === "medium"
      ? "medium"
      : msgScan.suspicious || bioScan.suspicious
      ? "low"
      : "none";

  const severity = computeReportSeverity({
    reason,
    riskLevel: riskSummary?.level || "low",
    scamSeverity,
  });

  const cues = [];
  if (reason === "underage") {
    cues.push("Urgent: suspected underage account requires immediate human review and legal escalation.");
  }
  if (msgScan.suspicious) {
    cues.push(`Reported message cues: ${msgScan.reasons.join("; ")}.`);
  }
  if (bioScan.suspicious) {
    cues.push(`Public bio cues: ${bioScan.reasons.join("; ")}.`);
  }
  if (riskSummary && riskSummary.level !== "low" && riskSummary.reasons?.length) {
    cues.push(`Account metadata signals (${riskSummary.level}): ${riskSummary.reasons.join("; ")}.`);
  }
  if (cues.length === 0) {
    cues.push("No automated risk indicators matched; review reporter details and context manually.");
  }

  const suggestedCategory =
    reason === "underage"
      ? "underage"
      : msgScan.suggested_category || bioScan.suggested_category || reason;

  return {
    severity,
    suggested_category: suggestedCategory,
    summary_points: cues,
    has_reporter_details: Boolean(String(details || "").trim()),
    human_review_required: true,
    autonomous_ban_allowed: false,
  };
}

module.exports = {
  computeReportSeverity,
  buildAuthorizedTriageSummary,
};
