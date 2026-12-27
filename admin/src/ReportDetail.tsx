import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AccountForm } from "./AccountForm";
import { api, ApiError, type Outcome, type Person, type Report, type Staff } from "./api";
import { OUTCOMES, REASONS, when } from "./words";

type Props = { id: string; role: Staff["role"]; onSignedOut: () => void; onClosed: () => void };

export function ReportDetail({ id, role, onSignedOut, onClosed }: Props) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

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
      <h1>{REASONS[report.reason] ?? report.reason}</h1>
      <p className="muted">Reported {when(report.created_at)}</p>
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
