import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AccountForm } from "./AccountForm";
import { api, ApiError, type Outcome, type Person, type Report, type Staff } from "./api";
import { Icon } from "./icons";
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

  const back = <a className="back" href="#"><Icon name="back" />Back to reports</a>;
  if (!report) {
    return (
      <article>
        {back}
        {error
          ? <p className="error" role="alert">{error} <button onClick={load}>Try again</button></p>
          : <div className="loading" role="status"><span className="sr-only">Loading…</span><i /><i /><i /></div>}
      </article>
    );
  }
  return (
    <article>
      {back}
      <header>
        <h2>{REASONS[report.reason] ?? report.reason}</h2>
        <span className={report.reviewed_at ? "status" : "status open"}>{report.reviewed_at ? "Closed" : "Open"}</span>
        <p className="muted">Reported {when(report.created_at)}</p>
      </header>
      {report.reason === "underage" && (
        <p className="warning">
          <Icon name="alert" />
          <span>
            Do not copy, forward or download anything that may show a person under 18. Suspend the account, keep this report open so the
            evidence stays stored, and get legal advice.
          </span>
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      <div className="case">
        <div className="evidence">
          <div className="people">
            <section><h3>Reported member</h3><Member person={report.reported} until={report.reported.suspended_until} /></section>
            <section><h3>Reported by</h3><Member person={report.reporter} /></section>
          </div>
          <section>
            <h3>What {report.reporter.name ?? "the reporter"} wrote</h3>
            <p className="quote">{report.details || <span className="muted">Nothing</span>}</p>
          </section>
          {report.message && <section><h3>Reported message</h3><Message message={report.message} /></section>}
          {report.photo && <section><h3>Private photo</h3><Photo id={report.id} stored={report.photo.stored} /></section>}
          <section>
            <h3>Profile at the time</h3>
            <strong>{report.profile_then.name}</strong>
            <p className="quote">{report.profile_then.bio || <span className="muted">No bio</span>}</p>
          </section>
        </div>
        <div className="actions">
          {/* A new key after every change, so the form starts empty for the new state. */}
          <AccountForm key={report.history.length} report={report} role={role} onSignedOut={onSignedOut} onDone={load} />
          {report.reviewed_at
            ? (
              <section>
                <h3>Report closed</h3>
                <p><strong>{report.outcome ? OUTCOMES[report.outcome] : "Outcome not recorded"}</strong></p>
                {report.review_note && <p className="quote">{report.review_note}</p>}
                <p className="muted">{when(report.reviewed_at)}{report.reviewed_by && ` by ${report.reviewed_by}`}</p>
              </section>
            )
            : <CloseForm report={report} onSignedOut={onSignedOut} onDone={() => { load(); onClosed(); }} />}
        </div>
      </div>
    </article>
  );
}

/** The first letter of the name. Member photos are not shown to staff. */
export function Avatar({ name }: { name: string | null }) {
  return <span className="avatar" aria-hidden="true">{name ? [...name.trim()][0]?.toUpperCase() : "–"}</span>;
}

function Member({ person, until }: { person: Person; until?: string | null }) {
  return (
    <div className="member">
      <Avatar name={person.name} />
      <div>
        <strong>{person.name ?? "Deleted account"}</strong>
        {person.status && (
          <span className={person.status === "active" ? "status active" : "status bad"}>
            {person.status.replace("_", " ")}{until && ` until ${when(until)}`}
          </span>
        )}
        <div className="id">{person.id}</div>
      </div>
    </div>
  );
}

function Message({ message }: { message: NonNullable<Report["message"]> }) {
  return (
    <>
      {message.text !== null
        ? <p className="quote bubble">{message.text}</p>
        : (
          <p className="note">
            <Icon name={message.sealed ? "lock" : "image"} />
            <span>
              {message.sealed
                ? "This message is encrypted and the report did not include a working key, so nobody here can read it."
                : "This was a photo message. Photos sent in chat cannot be shown here."}
            </span>
          </p>
        )}
      <p className="muted">Sent {when(message.created_at)}</p>
    </>
  );
}

function Photo({ id, stored }: { id: string; stored: boolean }) {
  const [state, setState] = useState<"hidden" | "shown" | "failed">("hidden");
  if (!stored) return <p className="muted">No longer stored.</p>;
  if (state === "shown") {
    return (
      <>
        <img src={api.photoUrl(id)} alt="Private photo named in this report" onError={() => setState("failed")} />
        <button onClick={() => setState("hidden")}><Icon name="eyeOff" />Hide photo</button>
      </>
    );
  }
  return (
    <>
      {state === "failed" && <p className="error" role="alert">The photo could not be loaded.</p>}
      <button onClick={() => setState("shown")}><Icon name="eye" />Show photo</button>
      <p className="muted">Each view is recorded with your name.</p>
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
    <form onSubmit={submit}>
      <h3>Close this report</h3>
      <fieldset className="choices">
        <legend className="sr-only">Outcome</legend>
        <label className="choice"><input type="radio" name="outcome" value="no_action" required />{OUTCOMES.no_action}</label>
        <label className="choice"><input type="radio" name="outcome" value="action_taken" required />{OUTCOMES.action_taken}</label>
      </fieldset>
      <p className="muted">Closing only records your decision. To act on the account, use the section above.</p>
      <label>Note for other staff (optional)<textarea name="note" rows={3} maxLength={1000} /></label>
      {report.photo?.deleted_when_closed && (
        <label className="confirm warning">
          <input type="checkbox" required />
          The member already deleted this photo. Closing the report deletes our copy for good.
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? "Closing…" : "Close report"}</button>
    </form>
  );
}
