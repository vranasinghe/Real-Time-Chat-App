import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Queue, type ReportRow, type Staff } from "./api";
import { Icon } from "./icons";
import { Avatar, ReportDetail } from "./ReportDetail";
import { ago, OUTCOMES, REASONS, when } from "./words";

// The open report is in the address (#<id>), so Back and reload work.
const selectedId = () => window.location.hash.slice(1);

type Props = { queue: Queue; role: Staff["role"]; onSignedOut: () => void; onLoaded: () => void };

export function Reports({ queue, role, onSignedOut, onLoaded }: Props) {
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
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
    setBusy(true);
    try {
      const page = await api.reports(queue, offset);
      if (request !== latest.current) return; // a newer request replaced this one
      setTotal(page.total);
      // Reports closed meanwhile shift the pages, so the same row can arrive twice.
      setRows((old) => offset === 0 || !old ? page.reports
        : [...old, ...page.reports.filter((r) => !old.some((o) => o.id === r.id))]);
      onLoaded();
    } catch (err) {
      if (request !== latest.current) return;
      if ((err as ApiError).status === 401) return onSignedOut();
      setError((err as ApiError).message);
    }
    setBusy(false);
  }, [queue, onSignedOut, onLoaded]);

  useEffect(() => { load(0); }, [load]);

  return (
    <div className={selected ? "inbox reading" : "inbox"}>
      <section className="list" aria-label="Report list">
        <div className="list-head">
          <h1>{queue === "open" ? "Open reports" : "Closed reports"}</h1>
          <button className="round" onClick={() => load(0)} disabled={busy} aria-label="Refresh" title="Refresh"><Icon name="refresh" /></button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {!rows && !error && <div className="loading rows" role="status"><span className="sr-only">Loading…</span><i /><i /><i /><i /></div>}
        {rows?.length === 0 && (
          <div className="empty">
            <Icon name="check" />
            <strong>{queue === "open" ? "No open reports" : "No closed reports yet"}</strong>
            <p>{queue === "open" ? "New reports from members appear here." : "A report moves here when someone closes it."}</p>
          </div>
        )}
        <ul>
          {rows?.map((r) => (
            <li key={r.id}>
              <a href={`#${r.id}`} aria-current={r.id === selected || undefined}>
                <Avatar name={r.reported.name} />
                <span className="name">{r.reported.name ?? "Deleted account"}</span>
                <time dateTime={r.created_at} title={when(r.created_at)}>{ago(r.created_at)}</time>
                <span className={r.reason === "underage" ? "reason urgent" : "reason"}>
                  {r.reason === "underage" && <Icon name="alert" />}{REASONS[r.reason] ?? r.reason}
                </span>
                {(r.has_message || r.has_photo) && (
                  <span className="has">
                    {r.has_message && <span title="Includes a message"><Icon name="message" /><span className="sr-only">Includes a message</span></span>}
                    {r.has_photo && <span title="Includes a private photo"><Icon name="image" /><span className="sr-only">Includes a private photo</span></span>}
                  </span>
                )}
                {r.outcome && <span className="outcome">{OUTCOMES[r.outcome]}</span>}
              </a>
            </li>
          ))}
        </ul>
        {rows && rows.length < total && (
          <div className="more">
            <span>{rows.length} of {total}</span>
            <button onClick={() => load(rows.length)} disabled={busy}>Show more</button>
          </div>
        )}
      </section>
      <section className="detail" aria-label="Report">
        {selected
          ? <ReportDetail key={selected} id={selected} role={role} onSignedOut={onSignedOut} onClosed={() => load(0)} />
          : (
            <div className="empty">
              <Icon name={queue === "open" ? "inbox" : "archive"} />
              <strong>Choose a report to read it</strong>
              {queue === "open" && <p>Reports about someone who may be under 18 come first, then the oldest.</p>}
            </div>
          )}
      </section>
    </div>
  );
}
