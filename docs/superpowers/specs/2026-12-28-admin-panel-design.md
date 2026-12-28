# Admin panel: staff sign-in, reports inbox and account actions

Approved in conversation on 2026-12-28. It narrows P2-08 and P2-10 of `docs/implementation/PHASE_02_IMPLEMENTATION_PLAN.md` to the smallest part that is useful alone.

## Why

Members can already report each other, but reports are only stored. Reading one means running SQL by hand, so in practice nobody does.

## Goals

- A staff member signs in with e-mail, password and a six-digit authenticator code.
- They see open reports, `underage` first, then oldest first.
- They open one report, read its evidence and close it with an outcome and a note.
- Every sign-in, evidence view and closed report is recorded, and the record cannot be edited.

## Not in this part

User search, an audit log screen, appeals, statistics, password change, photo removal.

## Approaches

1. **`is_admin` on `profiles`.** Least code. Rejected: one stolen member account would open the admin panel.
2. **Separate staff accounts with JWTs** (the Phase 2 plan). Works, but a server-side session row is needed anyway so that a session can be ended.
3. **Separate staff accounts with random session tokens (chosen).** Only the token's hash is stored. A member token can never pass, because nothing is decoded: the token is either in `admin_sessions` or it is not.

## How it works

- **Tables** (migration 020): `admin_users`, `admin_sessions`, `audit_events`, and `user_reports.reviewed_by`, `outcome`, `review_note`.
- **Switch:** the API exists only when `ADMIN_ORIGIN` and `ADMIN_TOTP_KEY` are both set. Otherwise every `/api/admin` path answers 404.
- **Sign-in:** one request with all three values and one error message for every failure. Ten failures in 15 minutes stop further tries for that e-mail from that network address, so a stranger who knows a staff e-mail cannot lock its owner out. A code works once.
- **Session:** `HttpOnly`, `SameSite=Strict` cookie. Ends after 30 idle minutes or 8 hours. Disabling a staff account ends it at once.
- **Writes** need the `X-Requested-With: dateza-admin` header and an `Origin` equal to `ADMIN_ORIGIN`.
- **Evidence:** a sealed encrypted message is labelled as unreadable; its ciphertext is not sent. Photo messages are named, not shown, because their body holds a decryption key. A reported private photo loads only when asked for. Each view writes its audit row first; if that fails, nothing is shown.
- **Closing** writes the outcome and the audit row in one transaction. The screen warns when closing will permanently delete a photo its owner already removed.
- **Staff accounts** are created only by `backend/scripts/admin-create.js`, run by the owner. It prints a generated password and the authenticator secret once.
- **The demo admin button** (`ADMIN_DEMO_LOGIN=true`) signs in without credentials, for trying the dashboard on one computer. The server refuses to start with it in production, or with a database or dashboard address that is not local. An online demo would need its own made-up data, because an admin reads real reports.
- **Dashboard:** `admin/`, a separate Vite and React site with its own Vercel project that proxies `/api/*` to the backend.

## Our calls

- Two roles, `moderator` and `admin`. Only an admin can ban or reinstate.
- `audit_events` refuses `UPDATE` and `DELETE` with a trigger. There is no `TRUNCATE` trigger: the migration guard refuses any file containing that word on a hosted database, and going around the guard is worse than the gap.
- Demo reports are not listed.

## Part 2: acting on the account

Approved on 2026-12-28, after part 1.

- **Always through a report.** Staff act on the member a report names, so the record always says why, and demo accounts cannot be reached. Rejected: actions on any member id, which needs a member search first.
- **Moderators** suspend for 1, 7 or 30 days, or until an admin lifts it. **Admins** can also ban and reinstate.
- **A suspension applies only to an active account.** Otherwise a moderator could shorten a colleague's suspension or turn a ban into a suspension.
- **A note is required** and stays with staff. The report shows every earlier action on the same member.
- **One transaction** holds the status change and its audit row. Connections close after the commit.
- **Acting does not close the report.** A report of someone under 18 must stay open to keep its evidence.
- **The member is told a reason and the end date** (added after part 2). Staff choose the reason from six fixed ones. Rejected: showing the note, because it can name the person who reported them. E-mail waits until Resend is verified.
- **The app shows it on the sign-in screen**, at once when the app is open. Google sign-in returns the reason from the code exchange, not in the redirect URL, which browsers keep in their history.
- **No second code check before a ban.** The Phase 2 plan asks for one; it is still to do.
