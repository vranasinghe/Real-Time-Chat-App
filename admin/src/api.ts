export type Staff = { email: string; role: "moderator" | "admin" };
export type Person = { id: string; name: string | null; status: string | null };
export type AccountAction = "suspend" | "ban" | "reinstate";
export type AccountEvent = "member_suspended" | "member_banned" | "member_reinstated";
export type Outcome = "no_action" | "action_taken";
export type Queue = "open" | "closed";

export type ReportRow = {
  id: string;
  reason: string;
  created_at: string;
  reviewed_at: string | null;
  outcome: Outcome | null;
  reported: Person;
  has_message: boolean;
  has_photo: boolean;
};

export type Report = {
  id: string;
  reason: string;
  details: string;
  created_at: string;
  reported: Person & { suspended_until: string | null };
  reporter: Person;
  history: { action: AccountEvent; at: string; by: string; note: string }[];
  profile_then: { name: string; bio: string | null };
  message: { kind: string; text: string | null; sealed: boolean; created_at: string } | null;
  photo: { stored: boolean; deleted_when_closed: boolean } | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  outcome: Outcome | null;
  review_note: string | null;
};

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/admin${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Requested-With": "dateza-admin" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "The server cannot be reached. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "The server is not answering properly. Try again in a minute.");
  return data as T;
}

export const api = {
  me: () => call<{ staff: Staff }>("GET", "/me"),
  signIn: (email: string, password: string, code: string) => call<{ staff: Staff }>("POST", "/login", { email, password, code }),
  // The demo admin button exists only on a developer's own computer (ADMIN_DEMO_LOGIN on the server).
  demoEnabled: () => call<{ enabled: boolean }>("GET", "/demo").then((r) => r.enabled, () => false),
  signInDemo: () => call<{ staff: Staff }>("POST", "/demo"),
  signOut: () => call<null>("POST", "/logout"),
  reports: (status: Queue, offset: number) =>
    call<{ reports: ReportRow[]; total: number }>("GET", `/reports?status=${status}&offset=${offset}`),
  total: (status: Queue) =>
    call<{ total: number }>("GET", `/reports?status=${status}&limit=1`).then((r) => r.total),
  report: (id: string) => call<Report>("GET", `/reports/${encodeURIComponent(id)}`),
  resolve: (id: string, outcome: Outcome, note: string) =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/resolve`, { outcome, note }),
  // reason: what the member is told, a key of REASONS. days: how long a suspension lasts; null means until an admin lifts it
  act: (id: string, action: AccountAction, body: { note: string; reason?: string; days?: number | null }) =>
    call<{ ok: true }>("POST", `/reports/${encodeURIComponent(id)}/${action}`, body),
  photoUrl: (id: string) => `/api/admin/reports/${encodeURIComponent(id)}/photo`,
};
