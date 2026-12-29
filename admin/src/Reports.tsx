import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type ReportRow, type Staff } from "./api";
import { ReportDetail } from "./ReportDetail";
import { OUTCOMES, REASONS, when } from "./words";

// The open report is in the address (#<id>), so Back and reload work.
const selectedId = () => window.location.hash.slice(1);

export function Reports({ role, onSignedOut }: { role: Staff["role"]; onSignedOut: () => void }) {
  const [status, setStatus] = useState<"open" | "closed">("open");
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(selectedId);
  const latest = useRef(0);

  useEffect(() => {
    const follow = () => setSelected(selectedId());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  const load = useCallback(async (offset: number) => {
    const request = ++latest.current;
    setError("");
    try {
      const page = await api.reports(status, offset);
      if (request !== latest.current) return; // a newer request replaced this one
      setTotal(page.total);
      // Reports closed meanwhile shift the pages, so the same row can arrive twice.
      setRows((old) => offset === 0 || !old ? page.reports
        : [...old, ...page.reports.filter((r) => !old.some((o) => o.id === r.id))]);
    } catch (err) {
      if (request !== latest.current) return;
      if ((err as ApiError).status === 401) onSignedOut();
      else setError((err as ApiError).message);
    }
  }, [status, onSignedOut]);

  useEffect(() => {
    setRows(null);
    load(0);
  }, [load]);

  return (
    <div className={selected ? "inbox reading" : "inbox"}>
      <section className="list" aria-label="Reports">
        <div className="tools">
          {(["open", "closed"] as const).map((s) => (
            <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>{s === "open" ? "Open" : "Closed"}</button>
          ))}
          <button className="refresh" onClick={() => load(0)}>Refresh</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {!rows && !error && <p className="muted pad">Loading…</p>}
        {rows?.length === 0 && <p className="muted pad">{status === "open" ? "No open reports." : "No closed reports yet."}</p>}
        <ul>
          {rows?.map((r) => (
            <li key={r.id}>
              <a href={`#${r.id}`} aria-current={r.id === selected || undefined}>
                <span className={r.reason === "underage" || r.severity === "critical" || r.severity === "high" ? "reason urgent" : "reason"}>
                  {REASONS[r.reason] ?? r.reason}
                  {r.severity ? ` [${r.severity}]` : ""}
                </span>
                <time dateTime={r.created_at}>{when(r.created_at)}</time>
                <span className="about">
                  {r.reported.name ?? "Deleted account"}
                  {r.case_status && r.case_status !== "open" && r.case_status !== "closed" && ` · ${r.case_status.replace("_", " ")}`}
                  {r.assignee_email && ` · ${r.assignee_email}`}
                  {r.has_message && " · message"}
                  {r.has_photo && " · private photo"}
                  {r.outcome && ` · ${OUTCOMES[r.outcome].toLowerCase()}`}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {rows && rows.length > 0 && (
          <p className="muted pad">
            {rows.length} of {total}{" "}
            {rows.length < total && <button onClick={() => load(rows.length)}>Show more</button>}
          </p>
        )}
      </section>
      <section className="detail" aria-label="Report">
        {selected
          ? <ReportDetail key={selected} id={selected} role={role} onSignedOut={onSignedOut} onClosed={() => load(0)} />
          : <p className="center muted">Choose a report to read it.</p>}
      </section>
    </div>
  );
}
