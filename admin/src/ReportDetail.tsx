import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AccountForm } from "./AccountForm";
import { api, ApiError, type Outcome, type Person, type Report, type Staff } from "./api";
import { OUTCOMES, REASONS, when } from "./words";

type Props = { id: string; role: Staff["role"]; onSignedOut: () => void; onClosed: () => void };

export function ReportDetail({ id, role, onSignedOut, onClosed }: Props) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [purgeCode, setPurgeCode] = useState("");
  const [purgeBusy, setPurgeBusy] = useState(false);

  const load = useCallback(() => {
    let wanted = true;
    setError("");
    api.report(id).then((r) => wanted && setReport(r), (err: ApiError) => {
      if (!wanted) return;
      if (err.status === 401) onSignedOut();
      else setError(err.status === 404 ? "This report does not exist." : err.message);
    });
    return () => { wanted = false; };
  }, [id, onSignedOut]);
  useEffect(load, [load]);
  useEffect(() => {
    window.scrollTo(0, 0); // in braces: newer browsers return a promise, which React would call as a clean-up
  }, []);

  if (!report) {
    return (
      <article>
        <a className="back" href="#">Back to reports</a>
        {error ? <p className="error" role="alert">{error} <button onClick={load}>Try again</button></p> : <p className="muted">Loading…</p>}
      </article>
    );
  }
  return (
    <article>
      <a className="back" href="#">Back to reports</a>
      <h1>
        {REASONS[report.reason] ?? report.reason}
        {report.severity ? <span className="status" style={{ marginLeft: 8 }}>{report.severity}</span> : null}
      </h1>
      <p className="muted">
        Reported {when(report.created_at)}
        {report.case_status ? ` · Status: ${report.case_status.replace("_", " ")}` : ""}
        {report.assignee_email ? ` · Assigned to ${report.assignee_email}` : ""}
      </p>
      {!report.reviewed_at && (
        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.75rem", flexWrap: "wrap" }}>
          {(["in_review", "escalated"] as const).map((st) => (
            <button
              key={st}
              disabled={assignBusy}
              onClick={async () => {
                setAssignBusy(true);
                setError("");
                try {
                  await api.assignReport(report.id, st);
                  load();
                } catch (err) {
                  const e = err as ApiError;
                  if (e.status === 401) return onSignedOut();
                  setError(e.message);
                } finally {
                  setAssignBusy(false);
                }
              }}
            >
              {st === "in_review" ? "Claim & mark in review" : "Escalate case"}
            </button>
          ))}
        </div>
      )}
      {report.triage_summary && (
        <section className="note" style={{ marginBottom: "0.75rem" }}>
          <strong>Triage summary (human review required — no autonomous ban):</strong>
          <ul style={{ margin: "0.35rem 0 0 1.1rem" }}>
            {report.triage_summary.summary_points.map((pt, i) => <li key={i}>{pt}</li>)}
          </ul>
        </section>
      )}
      {report.risk_summary && (
        <section className="note" style={{ marginBottom: "0.75rem" }}>
          <strong>Behavioral risk indicators ({report.risk_summary.level}, score {report.risk_summary.score}/100):</strong>
          <div className="muted">{report.risk_summary.notice}</div>
          {report.risk_summary.reasons.length > 0 ? (
            <ul style={{ margin: "0.35rem 0 0 1.1rem" }}>
              {report.risk_summary.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          ) : (
            <div className="muted">No active metadata risk signals.</div>
          )}
        </section>
      )}
      {report.reason === "underage" && (
        <p className="warning">
          Do not copy, forward or download anything that may show a person under 18. Suspend the account, keep this report open so the
          evidence stays stored, and get legal advice.
        </p>
      )}

      <dl>
        <dt>Reported member</dt><dd><Member person={report.reported} until={report.reported.suspended_until} /></dd>
        <dt>Reported by</dt><dd><Member person={report.reporter} /></dd>
        <dt>What they wrote</dt><dd className="quote">{report.details || <span className="muted">Nothing</span>}</dd>
        <dt>Profile at the time</dt>
        <dd><strong>{report.profile_then.name}</strong><div className="quote">{report.profile_then.bio || <span className="muted">No bio</span>}</div></dd>
        {report.message && <><dt>Reported message</dt><dd><Message message={report.message} /></dd></>}
        {report.photo && <><dt>Private photo</dt><dd><Photo id={report.id} stored={report.photo.stored} /></dd></>}
      </dl>

      {error && <p className="error" role="alert">{error}</p>}
      {/* A new key after every change, so the form starts empty for the new state. */}
      <AccountForm key={report.history.length} report={report} role={role} onSignedOut={onSignedOut} onDone={load} />
      {report.reviewed_at
        ? (
          <section className="closed">
            <h2>Closed: {report.outcome ? OUTCOMES[report.outcome].toLowerCase() : "outcome not recorded"}</h2>
            <p className="muted">{when(report.reviewed_at)}{report.reviewed_by && ` by ${report.reviewed_by}`}</p>
            {report.review_note && <p className="quote">{report.review_note}</p>}
            {report.evidence_purged_at ? (
              <p className="muted">Evidence purged {when(report.evidence_purged_at)}.</p>
            ) : (
              <>
                {report.evidence_expires_at && <p className="muted">Evidence retention scheduled until {when(report.evidence_expires_at)}.</p>}
                {role === "admin" && (
                  <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="6-digit TOTP"
                      maxLength={6}
                      value={purgeCode}
                      onChange={(e) => setPurgeCode(e.target.value)}
                      style={{ width: 130 }}
                    />
                    <button
                      disabled={purgeBusy || purgeCode.trim().length !== 6}
                      onClick={async () => {
                        setPurgeBusy(true);
                        setError("");
                        try {
                          await api.purgeEvidence(report.id, purgeCode.trim());
                          setPurgeCode("");
                          load();
                        } catch (err) {
                          const e = err as ApiError;
                          if (e.status === 401) return onSignedOut();
                          setError(e.message);
                        } finally {
                          setPurgeBusy(false);
                        }
                      }}
                    >
                      {purgeBusy ? "Purging…" : "Purge closed evidence"}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )
        : <CloseForm report={report} onSignedOut={onSignedOut} onDone={() => { load(); onClosed(); }} />}
    </article>
  );
}

function Member({ person, until }: { person: Person; until?: string | null }) {
  return (
    <>
      <strong>{person.name ?? "Deleted account"}</strong>
      {person.status && person.status !== "active" && <span className="status">{person.status.replace("_", " ")}{until && ` until ${when(until)}`}</span>}
      <div className="muted id">{person.id}</div>
    </>
  );
}

function Message({ message }: { message: NonNullable<Report["message"]> }) {
  return (
    <>
      {message.text !== null
        ? <div className="quote">{message.text}</div>
        : (
          <p className="note">
            {message.sealed
              ? "This message is encrypted and the report did not include a working key, so nobody here can read it."
              : "This was a photo message. Photos sent in chat cannot be shown here."}
          </p>
        )}
      <div className="muted">Sent {when(message.created_at)}</div>
    </>
  );
}

function Photo({ id, stored }: { id: string; stored: boolean }) {
  const [state, setState] = useState<"hidden" | "shown" | "failed">("hidden");
  if (!stored) return <span className="muted">No longer stored.</span>;
  if (state === "shown") {
    return (
      <>
        <img src={api.photoUrl(id)} alt="Private photo named in this report" onError={() => setState("failed")} />
        <div><button onClick={() => setState("hidden")}>Hide photo</button></div>
      </>
    );
  }
  return (
    <>
      {state === "failed" && <p className="error" role="alert">The photo could not be loaded.</p>}
      <button onClick={() => setState("shown")}>Show photo</button>
      <div className="muted">Each view is recorded with your name.</div>
    </>
  );
}

function CloseForm({ report, onSignedOut, onDone }: { report: Report; onSignedOut: () => void; onDone: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api.resolve(report.id, values.get("outcome") as Outcome, String(values.get("note")));
      onDone();
    } catch (err) {
      const { status, message } = err as ApiError;
      if (status === 401) return onSignedOut();
      if (status === 409) return onDone(); // somebody else closed it: show how
      setError(message);
      setBusy(false);
    }
  }

  return (
    <form className="close" onSubmit={submit}>
      <h2>Close this report</h2>
      <fieldset>
        <legend className="sr-only">Outcome</legend>
        <label className="choice"><input type="radio" name="outcome" value="no_action" required />{OUTCOMES.no_action}</label>
        <label className="choice"><input type="radio" name="outcome" value="action_taken" required />{OUTCOMES.action_taken}</label>
        <p className="muted">Closing only records your decision. To act on the account, use the section above.</p>
      </fieldset>
      <label>Note for other staff (optional)<textarea name="note" rows={3} maxLength={1000} /></label>
      {report.photo?.deleted_when_closed && (
        <label className="choice warning">
          <input type="checkbox" required />
          The member already deleted this photo. Closing the report deletes our copy for good.
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? "Closing…" : "Close report"}</button>
    </form>
  );
}
