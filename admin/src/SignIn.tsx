import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Staff } from "./api";
import { Mark } from "./icons";

export function SignIn({ notice, onSignedIn }: { notice: string; onSignedIn: (staff: Staff) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState<boolean | null>(null); // null: still asking
  useEffect(() => { api.demoEnabled().then(setDemo); }, []);

  async function enterDemo() {
    setBusy(true);
    setError("");
    try {
      onSignedIn((await api.signInDemo()).staff);
    } catch (err) {
      setError((err as ApiError).message);
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setError("");
    try {
      const code = String(values.get("code")).replace(/\s/g, "");
      onSignedIn((await api.signIn(String(values.get("email")), String(values.get("password")), code)).staff);
    } catch (err) {
      setError((err as ApiError).message);
      setBusy(false);
      const field = form.elements.namedItem("code") as HTMLInputElement;
      field.value = "";
      field.focus();
    }
  }

  const form = (
    <form onSubmit={submit}>
      <label>E-mail<input name="email" type="email" autoComplete="username" required autoFocus={!demo} /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <label>
        Code from your authenticator app
        <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*(\d\s*){6}" title="Six digits" required />
      </label>
      <button className={demo ? undefined : "primary"} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  );

  if (demo === null) return null;
  return (
    <main className="sign-in">
      <div className="brand"><Mark /><strong>Dateza</strong></div>
      <div className="panel">
        <h1>Staff sign-in</h1>
        {(error || notice) && <p className={error ? "error" : "note"} role="alert">{error || notice}</p>}
        {demo ? (
          <>
            <button className="primary" onClick={enterDemo} disabled={busy}>{busy ? "Signing in…" : "Continue as demo admin"}</button>
            <p className="muted">No password or code. Works only on this computer, with its local database.</p>
            <details><summary>Sign in with a staff account</summary>{form}</details>
          </>
        ) : form}
      </div>
    </main>
  );
}
