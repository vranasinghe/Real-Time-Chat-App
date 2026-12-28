import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Queue, type Staff } from "./api";
import { Icon, Mark } from "./icons";
import { Reports } from "./Reports";
import { SignIn } from "./SignIn";

const QUEUES = [
  { queue: "open", label: "Open reports", icon: "inbox" },
  { queue: "closed", label: "Closed reports", icon: "archive" },
] as const;

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [notice, setNotice] = useState("");
  const [queue, setQueue] = useState<Queue>("open");
  const [totals, setTotals] = useState<Partial<Record<Queue, number>>>({});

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

  // Only a help beside the menu: when it fails, the list itself says what is wrong.
  const count = useCallback(() => {
    Promise.all([api.total("open"), api.total("closed")]).then(([open, closed]) => setTotals({ open, closed }), () => {});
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

  function open(next: Queue) {
    setQueue(next);
    window.location.hash = ""; // the open report belongs to the other list
  }

  if (staff === undefined) return <p className="starting"><Mark /><span className="sr-only">Loading…</span></p>;
  if (!staff) return <SignIn notice={notice} onSignedIn={(s) => { setNotice(""); setStaff(s); }} />;
  return (
    <div className="shell">
      <header className="side">
        <div className="brand"><Mark /><strong>Dateza</strong><span>Staff</span></div>
        <nav aria-label="Reports">
          {QUEUES.map((q) => (
            <button key={q.queue} aria-current={queue === q.queue ? "page" : undefined} onClick={() => open(q.queue)}>
              <Icon name={q.icon} />{q.label}
              {totals[q.queue] !== undefined && <span className="count">{totals[q.queue]}</span>}
            </button>
          ))}
        </nav>
        <div className="me">
          <div>
            <strong title={staff.email}>{staff.email}</strong>
            <span>{staff.role === "admin" ? "Admin" : "Moderator"}</span>
          </div>
          <button className="round" onClick={signOut} aria-label="Sign out" title="Sign out"><Icon name="signOut" /></button>
        </div>
      </header>
      <main>
        {notice && <p className="error" role="alert">{notice}</p>}
        <Reports key={queue} queue={queue} role={staff.role} onSignedOut={signedOut} onLoaded={count} />
      </main>
    </div>
  );
}
