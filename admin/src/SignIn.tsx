import { useState, type FormEvent } from "react";
import { api, ApiError, type Staff } from "./api";

export function SignIn({ notice, onSignedIn }: { notice: string; onSignedIn: (staff: Staff) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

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

  return (
    <main className="sign-in">
      <h1>Dateza staff</h1>
      {(error || notice) && <p className={error ? "error" : "note"} role="alert">{error || notice}</p>}
      <form onSubmit={submit}>
        <label>E-mail<input name="email" type="email" autoComplete="username" required autoFocus /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <label>
          Code from your authenticator app
          <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*(\d\s*){6}" title="Six digits" required />
        </label>
        <button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
