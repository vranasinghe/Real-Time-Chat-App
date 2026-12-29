// Extensible adult eligibility, identity verification & age-assurance model.
//
// IMPORTANT LIMITATIONS & POLICY GUARDRAILS:
//   1. Self-declared date of birth (age.js / eligibility.js) prevents obvious underage
//      sign-ups and locks an underage date, but CANNOT prove real-world identity or age.
//   2. Email verification proves mailbox control only — NEVER identity or age.
//   3. No verified identity badge may be displayed unless identity_status === "verified"
//      AND age_assurance_status === "verified" with recorded provider attestation.
//   4. Facial age estimation MUST NEVER be used as the sole eligibility decision.
//   5. No paid provider is activated and no government ID documents or biometric templates
//      are collected or stored without explicit owner approval and a retention policy.

const IDENTITY_STATUSES = Object.freeze(["unverified", "pending", "verified", "failed"]);
const AGE_ASSURANCE_STATUSES = Object.freeze(["self_declared", "pending", "verified", "failed"]);

/**
 * Privacy-preserving verification provider contract.
 * Any future provider integration must implement this interface and return ONLY
 * minimized attestation results — never raw ID images or biometric data.
 */
class VerificationProvider {
  constructor(name) {
    this.name = name;
  }
  get configured() {
    return false;
  }
  async startSession(/* { userId, kind } */) {
    const err = new Error("Identity and age assurance verification is not configured on this server.");
    err.code = "verification_provider_unconfigured";
    err.status = 503;
    throw err;
  }
  verifyWebhook(/* headers, rawBody */) {
    return false;
  }
  parseAttestation(/* payload */) {
    return null;
  }
}

class DisabledVerificationProvider extends VerificationProvider {
  constructor() {
    super("none");
  }
}

const activeProvider = new DisabledVerificationProvider();

function safeStatus(value, allowed, fallback) {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

/**
 * Produces the member's own non-conflated verification status summary.
 * Never infers identity or age verification from email verification alone.
 */
function summarizeVerification(row) {
  const emailVerified = Boolean(row?.email_verified_at);
  const identityStatus = safeStatus(row?.identity_verification_status, IDENTITY_STATUSES, "unverified");
  const ageAssuranceStatus = safeStatus(row?.age_assurance_status, AGE_ASSURANCE_STATUSES, "self_declared");
  const verifiedBadgeEligible = identityStatus === "verified" && ageAssuranceStatus === "verified";

  return {
    email_verified: emailVerified,
    identity_status: identityStatus,
    age_assurance_status: ageAssuranceStatus,
    identity_verified_at: row?.identity_verified_at ?? null,
    age_assured_at: row?.age_assured_at ?? null,
    provider_configured: activeProvider.configured,
    verified_badge_eligible: verifiedBadgeEligible,
    self_declared_age_only: ageAssuranceStatus !== "verified",
  };
}

module.exports = {
  IDENTITY_STATUSES,
  AGE_ASSURANCE_STATUSES,
  VerificationProvider,
  DisabledVerificationProvider,
  activeProvider,
  summarizeVerification,
};
