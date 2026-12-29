export type Staff = { email: string; role: "moderator" | "admin"; is_demo?: boolean };
export type DemoStaffAccount = { key: "admin" | "staff"; email: string; role: "moderator" | "admin"; label: string };
export type Person = { id: string; name: string | null; status: string | null };
export type AccountAction = "suspend" | "ban" | "reinstate";
export type AccountEvent = "member_suspended" | "member_banned" | "member_reinstated";
export type Outcome = "no_action" | "action_taken";

export type AuditEventRow = {
  id: string;
  action: string;
  target_id: string | null;
  report_id: string | null;
  note: string | null;
  created_at: string;
  staff_email: string;
  staff_role: "moderator" | "admin";
};

export type ReportRow = {
  id: string;
  reason: string;
  severity?: "low" | "medium" | "high" | "critical";
  case_status?: "open" | "in_review" | "escalated" | "closed";
  assigned_to?: string | null;
  assignee_email?: string | null;
  created_at: string;
  reviewed_at: string | null;
  outcome: Outcome | null;
  reported: Person;
  has_message: boolean;
  has_photo: boolean;
};

export type RiskSummary = {
  score: number;
  level: "low" | "elevated" | "high";
  signal_count: number;
  reasons: string[];
  advisory_only: boolean;
  notice: string;
};

export type TriageSummary = {
  severity: "low" | "medium" | "high" | "critical";
  suggested_category: string;
  summary_points: string[];
  human_review_required: boolean;
  autonomous_ban_allowed: boolean;
};

export type Report = {
  id: string;
  reason: string;
  severity?: "low" | "medium" | "high" | "critical";
  case_status?: "open" | "in_review" | "escalated" | "closed";
  assigned_to?: string | null;
  assignee_email?: string | null;
  details: string;
  created_at: string;
  reported: Person & { suspended_until: string | null };
  reporter: Person;
  history: { action: AccountEvent; at: string; by: string; note: string }[];
  profile_then: { name: string; bio: string | null };
  message: { kind: string; text: string | null; sealed: boolean; created_at: string } | null;
  photo: { stored: boolean; deleted_when_closed: boolean } | null;
  risk_summary?: RiskSummary;
  triage_summary?: TriageSummary;
  evidence_expires_at?: string | null;
  evidence_purged_at?: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  outcome: Outcome | null;
  review_note: string | null;
};

export type ModerationItem = {
  id: string;
  owner_id: string;
  owner_name: string | null;
  owner_status: string | null;
  content_type: "profile_photo" | "profile_bio" | "story_image" | "reported_evidence";
  content_ref_id: string | null;
  status: "pending" | "approved" | "quarantined" | "removed";
  severity: "low" | "medium" | "high" | "critical";
  reasons: string[];
  created_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  reviewer_email: string | null;
};

export type MemberSearchRow = {
  id: string;
  name: string | null;
  status: string;
  suspended_until: string | null;
  created_at: string;
  email_verified: boolean;
  profile_completed: boolean;
  open_reports: number;
  risk_summary: RiskSummary;
};

export type AppealRow = {
  id: string;
  user_id: string;
  user_name: string | null;
  user_status: string | null;
  suspended_until: string | null;
  target_type: "account_status" | "moderation_item";
  target_id: string | null;
  reason: string;
  status: "open" | "upheld" | "overturned";
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewer_email: string | null;
};

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`/api/admin${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Requested-With": "dateza-admin" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    throw new ApiError(
      0,
      aborted
        ? "The request timed out. The server may still be waking up — please try again."
        : "The server cannot be reached. Check your connection and try again."
    );
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error ?? "The server is not answering properly. Try again in a minute.",
      data?.code
    );
  }
  return data as T;
}

export const api = {
  me: () => call<{ staff: Staff }>("GET", "/me"),
  demoStatus: () => call<{ enabled: boolean; accounts: DemoStaffAccount[] }>("GET", "/demo-status"),
  demoSignIn: (role: "admin" | "staff") => call<{ staff: Staff }>("POST", "/demo-login", { role }),
  signIn: (email: string, password: string, code: string) => call<{ staff: Staff }>("POST", "/login", { email, password, code }),
  signOut: () => call<null>("POST", "/logout"),
  revokeAllSessions: (code: string, staffId?: string) =>
    call<{ ok: true; revoked: number }>("POST", "/sessions/revoke-all", { code, ...(staffId ? { staff_id: staffId } : {}) }),
  auditEvents: (offset = 0, limit = 50) =>
    call<{ events: AuditEventRow[]; total: number }>("GET", `/audit-events?limit=${limit}&offset=${offset}`),
  reports: (status: "open" | "closed", offset: number) =>
    call<{ reports: ReportRow[]; total: number }>("GET", `/reports?status=${status}&offset=${offset}`),
  report: (id: string) => call<Report>("GET", `/reports/${encodeURIComponent(id)}`),
  resolve: (id: string, outcome: Outcome, note: string) =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/resolve`, { outcome, note }),
  assignReport: (id: string, caseStatus: "open" | "in_review" | "escalated") =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/assign`, { case_status: caseStatus, assign_to_self: true }),
  purgeEvidence: (id: string, code: string, note = "") =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/purge-evidence`, { code, note }),
  moderationQueue: (status: "pending" | "quarantined" | "approved" | "removed" = "pending", offset = 0) =>
    call<{ items: ModerationItem[]; total: number }>("GET", `/moderation?status=${status}&offset=${offset}`),
  decideModeration: (id: string, decision: "approved" | "quarantined" | "removed", note = "") =>
    call<{ ok: true }>("POST", `/moderation/${encodeURIComponent(id)}/decision`, { decision, note }),
  searchMembers: (q: string) =>
    call<{ members: MemberSearchRow[] }>("GET", `/members/search?q=${encodeURIComponent(q)}`),
  appeals: (status: "open" | "upheld" | "overturned" = "open", offset = 0) =>
    call<{ appeals: AppealRow[]; total: number }>("GET", `/appeals?status=${status}&offset=${offset}`),
  decideAppeal: (id: string, decision: "upheld" | "overturned", note = "", code?: string) =>
    call<{ ok: true }>("POST", `/appeals/${encodeURIComponent(id)}/decide`, { decision, note, ...(code ? { code } : {}) }),
  // days: how long a suspension lasts; null means until an admin lifts it; code: fresh TOTP for ban/reinstate
  act: (id: string, action: AccountAction, note: string, days?: number | null, code?: string) =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/${action}`, { note, days, ...(code ? { code } : {}) }),
  photoUrl: (id: string) => `/api/admin/reports/${encodeURIComponent(id)}/photo`,
};
