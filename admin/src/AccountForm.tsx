import { useState, type FormEvent } from "react";
import { api, ApiError, type AccountAction, type Report, type Staff } from "./api";
import { ACCOUNT_EVENTS, REASONS, when } from "./words";

type Choice = { label: string; button: string; action: AccountAction; days?: number | null; danger?: boolean };

const SUSPEND: Choice[] = [
  { label: "Suspend for 1 day", button: "Suspend for 1 day", action: "suspend", days: 1 },
  { label: "Suspend for 7 days", button: "Suspend for 7 days", action: "suspend", days: 7 },
  { label: "Suspend for 30 days", button: "Suspend for 30 days", action: "suspend", days: 30 },
  { label: "Suspend until an admin lifts it", button: "Suspend account", action: "suspend", days: null },
];
const BAN: Choice = { label: "Ban for good", button: "Ban account", action: "ban", danger: true };
const REINSTATE: Choice = { label: "Reinstate: the member can sign in again", button: "Reinstate account", action: "reinstate" };

function choicesFor(status: string | null, role: Staff["role"]): Choice[] {
  const admin = role === "admin";
  if (status === "active") return admin ? [...SUSPEND, BAN] : SUSPEND;
  if (status === "suspended") return admin ? [REINSTATE, BAN] : [];
  if (status === "banned") return admin ? [REINSTATE] : [];
  return [];
}

function whyNothing(status: string | null) {
  if (status === null) return "This account no longer exists.";
  if (status === "suspended" || status === "banned") return "Only an admin can change this.";
  return "This account is closed or being deleted.";
}

type Props = { report: Report; role: Staff["role"]; onSignedOut: () => void; onDone: () => void };

export function AccountForm({ report, role, onSignedOut, onDone }: Props) {
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const choices = choicesFor(report.reported.status, role);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData(event.currentTarget);
      await api.act(report.id, chosen.action, {
        note: String(form.get("note")), reason: form.get("reason")?.toString(), days: chosen.days,
      });
      onDone();
    } catch (err) {
      const { status, message } = err as ApiError;
      if (status === 401) return onSignedOut();
      setError(message);
      setBusy(false);
    }
  }

  return (
    <section>
      <h3>The member's account</h3>
      {report.history.length > 0 && (
        <ul className="history">
          {report.history.map((h) => (
            <li key={h.at + h.action}>
              <strong>{ACCOUNT_EVENTS[h.action]}</strong>
              <p className="quote">{h.note}</p>
              <p className="muted">{when(h.at)} by {h.by}</p>
            </li>
          ))}
        </ul>
      )}
      {choices.length === 0 ? <p className="muted">{whyNothing(report.reported.status)}</p> : (
        <form onSubmit={submit}>
          <fieldset className="choices">
            <legend className="sr-only">What to do</legend>
            {choices.map((c) => (
              <label key={c.label} className="choice">
                <input type="radio" name="action" required checked={chosen === c} onChange={() => setChosen(c)} />{c.label}
              </label>
            ))}
          </fieldset>
          {chosen && (
            <>
              {chosen.action !== "reinstate" && (
                <label>Reason the member is told
                  <select name="reason" required defaultValue="">
                    <option value="" disabled>Choose a reason</option>
                    {Object.entries(REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              )}
              <label>Note (staff only)<textarea name="note" rows={2} maxLength={1000} required /></label>
              {chosen.action !== "reinstate" && (
                <p className="muted">
                  The member is signed out everywhere at once, and nobody can find or message them. Chats they already had stay visible to the other person.
                  {" "}{chosen.action === "suspend" ? "The member is told the reason and how long it lasts" : "The member is told the reason"}, but never your note or who reported them.
                </p>
              )}
              {error && <p className="error" role="alert">{error}</p>}
              <button className={chosen.danger ? "primary danger" : "primary"} disabled={busy}>{busy ? "Saving…" : chosen.button}</button>
            </>
          )}
        </form>
      )}
    </section>
  );
}
