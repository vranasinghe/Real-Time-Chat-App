import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type DemoStaffAccount, type Staff } from "./api";

type PortalRole = "admin" | "staff";

function initialPortalRole(): PortalRole {
  const params = new URLSearchParams(window.location.search);
  const role = params.get("demo") || params.get("role");
  return role === "staff" ? "staff" : "admin";
}

function requestedDemoRole(): PortalRole | null {
  const demo = new URLSearchParams(window.location.search).get("demo");
  return demo === "admin" || demo === "staff" ? demo : null;
}

export function SignIn({ notice, onSignedIn }: { notice: string; onSignedIn: (staff: Staff) => void }) {
  const [portalRole, setPortalRole] = useState<PortalRole>(initialPortalRole);
  const [demoAccounts, setDemoAccounts] = useState<DemoStaffAccount[]>([]);
  const [demoBusy, setDemoBusy] = useState<PortalRole | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const autoTried = useRef(false);

  const handleDemoSignIn = useCallback(async (role: PortalRole) => {
    setDemoBusy(role);
    setError("");
    try {
      const res = await api.demoSignIn(role);
      // Clean ?demo=... from URL so signing out does not immediately re-trigger auto-login
      if (window.location.search.includes("demo=")) {
        window.history.replaceState({}, "", window.location.pathname);
      }
      onSignedIn(res.staff);
    } catch (err) {
      setError((err as ApiError).message);
      setDemoBusy(null);
    }
  }, [onSignedIn]);

  useEffect(() => {
    let alive = true;
    api.demoStatus()
      .then((res) => {
        if (!alive || !res.enabled) return;
        setDemoAccounts(res.accounts);
        const autoRole = requestedDemoRole();
        if (autoRole && !autoTried.current) {
          autoTried.current = true;
          void handleDemoSignIn(autoRole);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [handleDemoSignIn]);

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
      <div className="sign-in-head">
        <h1>Dateza {portalRole === "admin" ? "Admin" : "Staff"} Portal</h1>
        <p className="muted">
          {portalRole === "admin"
            ? "Administrator sign-in (reports, moderation, bans, reinstatements, audit log)."
            : "Staff moderator sign-in (reports, moderation queue, appeals, member search)."}
        </p>
      </div>
      <div className="role-tabs" role="group" aria-label="Portal role">
        <button
          type="button"
          aria-pressed={portalRole === "admin"}
          onClick={() => setPortalRole("admin")}
        >
          Admin Login
        </button>
        <button
          type="button"
          aria-pressed={portalRole === "staff"}
          onClick={() => setPortalRole("staff")}
        >
          Staff Login
        </button>
      </div>
      {(error || notice) && <p className={error ? "error" : "note"} role="alert">{error || notice}</p>}

      {demoAccounts.length > 0 && (
        <section className="demo-box" aria-label="Demo accounts">
          <div className="demo-box-head">
            <strong>One-tap MVP Demo Access</strong>
            <span className="muted">No email or authenticator required when demo mode is enabled.</span>
          </div>
          <div className="role-tabs">
            {demoAccounts.map((acc) => (
              <button
                key={acc.key}
                type="button"
                className={acc.key === "admin" ? "primary" : ""}
                disabled={busy || demoBusy !== null}
                onClick={() => void handleDemoSignIn(acc.key)}
              >
                {demoBusy === acc.key ? "Signing in…" : acc.label}
              </button>
            ))}
          </div>
        </section>
      )}

      <form onSubmit={submit}>
        <label>E-mail<input name="email" type="email" autoComplete="username" required autoFocus /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        <label>
          Code from your authenticator app
          <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*(\d\s*){6}" title="Six digits" required />
        </label>
        <button className="primary" disabled={busy || demoBusy !== null}>
          {busy ? "Signing in…" : portalRole === "admin" ? "Sign in as Admin" : "Sign in as Staff"}
        </button>
      </form>
    </main>
  );
}
