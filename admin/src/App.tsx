import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Staff } from "./api";
import { Reports } from "./Reports";
import { SignIn } from "./SignIn";

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [notice, setNotice] = useState("");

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
  if (!staff) return <SignIn notice={notice} onSignedIn={(s) => { setNotice(""); setStaff(s); }} />;
  return (
    <>
      <header className="bar">
        <strong>Dateza staff</strong>
        <span className="muted who">{staff.email}</span>
        <button onClick={signOut}>Sign out</button>
      </header>
      {notice && <p className="error strip" role="alert">{notice}</p>}
      <Reports role={staff.role} onSignedOut={signedOut} />
    </>
  );
}
