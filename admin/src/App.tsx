import { useCallback, useEffect, useState } from "react";
import {
  api,
  ApiError,
  type AppealRow,
  type AuditEventRow,
  type MemberSearchRow,
  type ModerationItem,
  type Staff,
} from "./api";
import { Reports } from "./Reports";
import { SignIn } from "./SignIn";
import { when } from "./words";

function ModerationQueue({ onSignedOut }: { onSignedOut: () => void }) {
  const [status, setStatus] = useState<"pending" | "quarantined" | "approved" | "removed">("pending");
  const [items, setItems] = useState<ModerationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.moderationQueue(status, 0);
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [status, onSignedOut]);

  useEffect(() => { void load(); }, [load]);

  const act = async (id: string, decision: "approved" | "quarantined" | "removed") => {
    setError("");
    try {
      await api.decideModeration(id, decision);
      await load();
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    }
  };

  return (
    <main style={{ padding: "1.25rem", maxWidth: 960, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem", flexWrap: "wrap", gap: "0.5rem" }}>
        <h2>Moderation Queue ({total})</h2>
        <div style={{ display: "flex", gap: "0.4rem" }}>
          {(["pending", "quarantined", "approved", "removed"] as const).map((s) => (
            <button key={s} disabled={status === s} onClick={() => setStatus(s)}>{s}</button>
          ))}
          <button onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {items.length === 0 && !loading ? (
        <p className="muted">No {status} moderation items.</p>
      ) : (
        <ul className="history">
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.content_type}</strong> <span className="status">{item.severity}</span>{" "}
              <span className="muted">
                {when(item.created_at)} · member {item.owner_name ?? item.owner_id} ({item.owner_status ?? "unknown"})
              </span>
              {Array.isArray(item.reasons) && item.reasons.length > 0 && (
                <div className="quote">{item.reasons.join("; ")}</div>
              )}
              <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem" }}>
                <button onClick={() => void act(item.id, "approved")}>Approve</button>
                <button onClick={() => void act(item.id, "quarantined")}>Quarantine</button>
                <button onClick={() => void act(item.id, "removed")}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function AppealsQueue({ role, onSignedOut }: { role: Staff["role"]; onSignedOut: () => void }) {
  const [status, setStatus] = useState<"open" | "upheld" | "overturned">("open");
  const [appeals, setAppeals] = useState<AppealRow[]>([]);
  const [total, setTotal] = useState(0);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.appeals(status, 0);
      setAppeals(data.appeals);
      setTotal(data.total);
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [status, onSignedOut]);

  useEffect(() => { void load(); }, [load]);

  const decide = async (ap: AppealRow, decision: "upheld" | "overturned") => {
    setError("");
    try {
      await api.decideAppeal(ap.id, decision, "", codes[ap.id]);
      await load();
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    }
  };

  return (
    <main style={{ padding: "1.25rem", maxWidth: 960, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
        <h2>Appeals ({total})</h2>
        <div style={{ display: "flex", gap: "0.4rem" }}>
          {(["open", "upheld", "overturned"] as const).map((s) => (
            <button key={s} disabled={status === s} onClick={() => setStatus(s)}>{s}</button>
          ))}
          <button onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {appeals.length === 0 && !loading ? (
        <p className="muted">No {status} appeals.</p>
      ) : (
        <ul className="history">
          {appeals.map((ap) => (
            <li key={ap.id}>
              <strong>{ap.target_type.replace("_", " ")}</strong> ·{" "}
              <span>{ap.user_name ?? ap.user_id} ({ap.user_status ?? "unknown"})</span>{" "}
              <span className="muted">{when(ap.created_at)}</span>
              <div className="quote">{ap.reason}</div>
              {ap.status === "open" && (
                <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                  <button onClick={() => void decide(ap, "upheld")}>Uphold decision</button>
                  {(ap.target_type !== "account_status" || role === "admin") && (
                    <>
                      {ap.target_type === "account_status" && (
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="Admin 6-digit TOTP"
                          maxLength={6}
                          value={codes[ap.id] || ""}
                          onChange={(e) => setCodes((c) => ({ ...c, [ap.id]: e.target.value }))}
                          style={{ width: 150 }}
                        />
                      )}
                      <button onClick={() => void decide(ap, "overturned")}>Overturn</button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function MemberSearch({ onSignedOut }: { onSignedOut: () => void }) {
  const [q, setQ] = useState("");
  const [members, setMembers] = useState<MemberSearchRow[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const runSearch = async () => {
    if (q.trim().length < 2) return;
    setLoading(true);
    setError("");
    try {
      const data = await api.searchMembers(q.trim());
      setMembers(data.members);
      setSearched(true);
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main style={{ padding: "1.25rem", maxWidth: 960, margin: "0 auto" }}>
      <h2>Member Search</h2>
      <p className="muted">Demo accounts are excluded. Every search is logged in the staff audit trail.</p>
      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1rem" }}>
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by member ID or display name (min 2 chars)"
          style={{ flex: 1 }}
        />
        <button onClick={() => void runSearch()} disabled={loading || q.trim().length < 2}>
          {loading ? "Searching…" : "Search"}
        </button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {searched && members.length === 0 ? (
        <p className="muted">No matching members found.</p>
      ) : (
        <ul className="history">
          {members.map((m) => (
            <li key={m.id}>
              <strong>{m.name ?? "Unnamed"}</strong> <span className="status">{m.status}</span>{" "}
              <span className="muted">
                ID: {m.id} · Open reports: {m.open_reports} · Risk: {m.risk_summary.level} ({m.risk_summary.score}/100)
              </span>
              {m.risk_summary.reasons.length > 0 && (
                <div className="quote">{m.risk_summary.reasons.join("; ")}</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function AuditLog({ onSignedOut }: { onSignedOut: () => void }) {
  const [events, setEvents] = useState<AuditEventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (offset = 0, append = false) => {
    setLoading(true);
    setError("");
    try {
      const data = await api.auditEvents(offset, 50);
      setTotal(data.total);
      setEvents((prev) => (append ? [...prev, ...data.events] : data.events));
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 401) return onSignedOut();
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [onSignedOut]);

  useEffect(() => { void load(0, false); }, [load]);

  return (
    <main style={{ padding: "1.25rem", maxWidth: 960, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
        <h2>Audit log ({total})</h2>
        <button onClick={() => void load(0, false)} disabled={loading}>Refresh</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {events.length === 0 && !loading ? (
        <p className="muted">No audit events recorded yet.</p>
      ) : (
        <ul className="history">
          {events.map((ev) => (
            <li key={ev.id}>
              <strong>{ev.action}</strong>{" "}
              <span className="muted">
                {when(ev.created_at)} by {ev.staff_email} ({ev.staff_role})
                {ev.target_id ? ` · target ${ev.target_id}` : ""}
                {ev.report_id ? ` · report ${ev.report_id}` : ""}
              </span>
              {ev.note ? <div className="quote">{ev.note}</div> : null}
            </li>
          ))}
        </ul>
      )}
      {events.length < total && (
        <button onClick={() => void load(events.length, true)} disabled={loading} style={{ marginTop: "1rem" }}>
          {loading ? "Loading…" : "Show more"}
        </button>
      )}
    </main>
  );
}

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const [view, setView] = useState<"reports" | "moderation" | "appeals" | "members" | "audit">("reports");

  const start = useCallback(() => {
    setNotice("");
    api.me().then((r) => setStaff(r.staff), (err: ApiError) => {
      if (err.status !== 401) setNotice(err.message);
      setStaff(null);
    });
  }, []);
  useEffect(start, [start]);

  const signedOut = useCallback(() => {
    setNotice("Your session has ended. Sign in again to continue.");
    setStaff(null);
  }, []);

  async function signOut() {
    try {
      await api.signOut();
    } catch (err) {
      if ((err as ApiError).status !== 401) return setNotice(`You are still signed in. ${(err as ApiError).message}`);
    }
    setNotice("");
    setStaff(null);
  }

  if (staff === undefined) return <p className="center muted">Loading…</p>;
  if (!staff) return <SignIn notice={notice} onSignedIn={(s) => { setNotice(""); setView("reports"); setStaff(s); }} />;
  return (
    <>
      <header className="bar">
        <strong>Dateza staff</strong>
        <nav style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button onClick={() => setView("reports")} disabled={view === "reports"}>Reports</button>
          <button onClick={() => setView("moderation")} disabled={view === "moderation"}>Moderation</button>
          <button onClick={() => setView("appeals")} disabled={view === "appeals"}>Appeals</button>
          <button onClick={() => setView("members")} disabled={view === "members"}>Members</button>
          {staff.role === "admin" && (
            <button onClick={() => setView("audit")} disabled={view === "audit"}>Audit log</button>
          )}
        </nav>
        <span className="muted who">
          {staff.is_demo && <span className="demo-badge">DEMO</span>}
          {staff.email} ({staff.role})
        </span>
        <button onClick={signOut}>Sign out</button>
      </header>
      {notice && <p className="error strip" role="alert">{notice}</p>}
      {view === "audit" && staff.role === "admin" ? (
        <AuditLog onSignedOut={signedOut} />
      ) : view === "moderation" ? (
        <ModerationQueue onSignedOut={signedOut} />
      ) : view === "appeals" ? (
        <AppealsQueue role={staff.role} onSignedOut={signedOut} />
      ) : view === "members" ? (
        <MemberSearch onSignedOut={signedOut} />
      ) : (
        <Reports role={staff.role} onSignedOut={signedOut} />
      )}
    </>
  );
}
