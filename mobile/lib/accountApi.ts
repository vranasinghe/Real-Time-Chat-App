// Account-security and lifecycle calls: email verification, password reset,
// privacy settings, verification status, policy consents, session revocation,
// deactivation, deletion, and data export.

import { apiJson } from "./api";
import type { Eligibility, PrivacySettings, VerificationSummary } from "./types";

export interface AuthConfig {
  emailVerification: boolean;
  emailVerificationRequired?: boolean;
  passwordReset: boolean;
  /** The policy versions a new member must accept (undefined when the server could not be reached). */
  policies?: { terms: string; privacy: string };
}

export interface ConsentStatus {
  required: { terms: string; privacy: string };
  accepted: {
    terms: { version: string; accepted_at: string } | null;
    privacy: { version: string; accepted_at: string } | null;
  };
  needs_reacceptance: boolean;
}

export interface AccountStatusResponse {
  status: string;
  deactivated: boolean;
  deactivated_at: string | null;
  deletion_requested_at: string | null;
  deletion_scheduled_for: string | null;
  eligibility: Eligibility;
  verification: VerificationSummary;
  privacy_settings: PrivacySettings;
  consents: ConsentStatus;
}

/** What this server offers. If it can't be reached, assume nothing is available. */
export async function getAuthConfig(): Promise<AuthConfig> {
  try {
    return await apiJson<AuthConfig>("/api/auth/config", { retry: true });
  } catch {
    return { emailVerification: false, passwordReset: false };
  }
}

export const requestEmailCode = () => apiJson("/api/auth/verify-email/request", { method: "POST" });

export const confirmEmailCode = (code: string) =>
  apiJson("/api/auth/verify-email/confirm", { method: "POST", body: JSON.stringify({ code }) });

export const requestPasswordReset = (email: string) =>
  apiJson("/api/auth/password-reset/request", { method: "POST", body: JSON.stringify({ email: email.trim() }) });

export const confirmPasswordReset = (email: string, code: string, newPassword: string) =>
  apiJson("/api/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify({ email: email.trim(), code, new_password: newPassword }),
  });

export const logoutAllDevices = () => apiJson<{ ok: true }>("/api/auth/logout-all", { method: "POST" });

export const getAccountStatus = () => apiJson<AccountStatusResponse>("/api/account/status", { retry: true });

export const updatePrivacySettings = (patch: Partial<PrivacySettings>) =>
  apiJson<{ privacy_settings: PrivacySettings }>("/api/account/privacy", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });

export const acceptCurrentPolicies = (terms: string, privacy: string) =>
  apiJson<ConsentStatus>("/api/account/consents", {
    method: "POST",
    body: JSON.stringify({ terms, privacy }),
  });

export const deactivateAccount = () =>
  apiJson<{ ok: true; deactivated: boolean; deactivated_at: string }>("/api/account/deactivate", { method: "POST" });

export const reactivateAccount = () =>
  apiJson<{ ok: true; deactivated: boolean }>("/api/account/reactivate", { method: "POST" });

export const requestAccountDeletion = (password: string, reason?: string) =>
  apiJson<{ ok: true; status: string; deletion_requested_at: string; deletion_scheduled_for: string }>(
    "/api/account/delete-request",
    { method: "POST", body: JSON.stringify({ password, reason }) }
  );

export const cancelAccountDeletion = () =>
  apiJson<{ ok: true; status: string }>("/api/account/delete-cancel", { method: "POST" });

export const exportAccountData = () => apiJson<Record<string, unknown>>("/api/account/export");
