# Dateza — Known limitations

Status after Phase 0 (2026-11-22). Each item is something verified in the repository or by running it. "Planned" points to the task in `IMPLEMENTATION_TRACKER.md`. This list shrinks as phases land; do not describe Dateza as production-ready while the safety items below are open.

## A. Safety and product gaps (the reason the app is not launch-ready)

Fixed in Phase 1 and no longer limitations: age/eligibility gating (REST and sockets), invented onboarding data, unenforced e-mail verification, Google sign-in token in the URL, the placeholder policy's fictional date.

- **Member safety actions are available** from profile details and chat. Block is mutual in discovery, likes, status and chat access. Unmatch closes the conversation for both participants and prevents a later rematch. An unblock screen and a rematch flow are pending.
- **Reports are stored for review.** Staff read and close them in the dashboard (`admin/`), and suspend, ban or reinstate the reported member there. A suspended member is not told why or until when. There is no second code check before a ban. A member search, an audit log screen, an evidence retention job and an appeal channel are pending. Staff cannot change their own password; disable the account and create another. Evidence captures profile text and the selected message record. For an encrypted message, `evidence.message.opened` says whether the reporter's app supplied a valid key; only then is the text readable, and for a photo it holds the photo id and key. Expiring attachment bytes follow the existing media lifecycle.
- **Age is self-declared.** A minor can type an adult date. Layers that reduce this are in `SECURITY_CHECKLIST.md` §7; identity/age verification is Phase 10.
- **Sockets stay open** if a member's eligibility is lost by a direct database edit (only `setAccountStatus` closes them). Planned: Phase 2.
- **Apple Sign In is missing** (BLOCKED, needs an Apple developer account). It is required on iOS if Google sign-in is offered. The Facebook/Apple placeholder buttons were removed.
- **Google sign-in on the web app is not available** (the app says so); the server supports it. The native flow has not been run on a device or against real Google.
- **Real e-mail delivery (Resend) is untested.** Production now refuses to start without `RESEND_API_KEY` and `MAIL_FROM` — the next production deploy needs them.
- **AI writing help shares one daily allowance** between members and live demo visitors, so demo visitors can use it up. Members who joined before privacy policy `draft-2` were not asked to accept the new text; the app tells them where their answers go.
- **Policy texts are drafts** (terms `draft-1`, privacy `draft-2`, no effective date) and need legal review; no re-acceptance flow, no deletion, no data export. Planned: Phase 6.
- Discovery supports age range, city, spoken language and relationship intention. City is an optional self-declared label and matches case-insensitively. Spelling variants are not resolved. Distance and GPS search are pending. Stored legacy coordinates are not exposed.
- **Private photo reports need a person to review them.** Nobody is notified, so staff have to open the dashboard regularly; see `PRIVATE_PHOTO_REVIEW_RUNBOOK.md`. Screenshots cannot be prevented, and albums are stored in PostgreSQL (up to 30 MB per member).
- Uploaded images are not re-encoded (EXIF/GPS survives) and there is **no content moderation of any kind**; profile images are public by id; stories are visible to every eligible member. Planned: Phase 7.
- Matches carry an `expires_at` that nothing enforces (effectively permanent, matching decision Q1). Planned: Phase 2/4.
- Notifications are built on the client from stored data; no push, no persistence. Planned: Phase 5.
- **End-to-end encryption covers new chat messages, chat photos and like notes only.** Older messages, private albums, statuses and profiles are not covered. The server still sees who writes to whom, when, and how large a message is.
- **Encryption has not been reviewed by a security specialist or run on a real phone.** There is no forward secrecy: a stolen private key opens that member's past and future messages. The web app is weaker than the phone app, because its code comes from the server and its keys sit in browser storage.
- **A member who loses both the device and the recovery code loses their encrypted messages.** Nobody can restore them.
- **Both people need the app version with encryption.** Once one has it, the other must update before they can write to each other.
- Encrypted messages are cached locked; older plain messages are still cached as plain text. The edit-profile screen still pre-selects "male/female" when a value is empty (Phase 3).
- Manual e2e scripts `backend/test/chat.e2e.js` / `images.e2e.js` now use the real sign-up + onboarding API. They need a server with `REQUIRE_EMAIL_VERIFICATION=false` (development only); `npm run test:e2e` starts one on a throwaway database. They are not part of CI.

## B. UI that Phase 0 disabled or removed (not "broken": deliberately unavailable)

| Before | Now |
|---|---|
| "Verified Account" under every name | Shows the account email only; no badge until real verification exists |
| Attachment sheet: Document / Audio / Contact, and a "Send Mock" path that posted placeholder messages | Only Camera and Gallery remain |
| Phone/Video buttons in the chat header, `/call/audio` and `/call/video` screens | Hidden; the routes redirect to the chat list (`FEATURES.calls = false` in `mobile/lib/features.ts`) |
| Microphone icon in the chat input ("coming soon" alert) | Hidden (`FEATURES.voiceMessages = false`) |
| Profile menu "Notifications" and "Language" showing a fake alert | Dimmed and labelled "Not available yet" ("Notification settings"); not pressable |
| Edit-profile: editable email and a pre-filled fake phone number, neither saved | Email shown read-only; phone field removed |
| Swipe-card three-dot "Report or Share" alert | Removed |

Existing `location`-kind chat messages (if any exist in a database) still render; no UI can create new ones.

**Observed but intentionally left alone (outside the listed Phase 0 items):** `mobile/app/search.tsx` draws its own on-screen keyboard whose "123", emoji and microphone keys and per-row "…" buttons do nothing; stories offer "preset" and "paste a URL" options (`mobile/app/(tabs)/index.tsx`) — whether pasted URLs go through the secure upload path was not verified. Both belong to the Phase 8 UI pass / Phase 7.

## C. Demo and fixture isolation

- Development showcase fixtures and the three older mock profiles are seeded only into local, non-production databases. They appear in discovery for local development accounts. Live demos use separate, room-scoped copies.
- The offline demo in the app uses its own ids (`demo-showcase-*`) and never talks to the backend.
- `backend/public/profiles/tessa.png` is an **orphan**: it exists only in the backend folder and no catalog entry references it. It was kept (nothing is deleted without approval); `showcase.test.js` lists it in `KNOWN_ORPHAN_PHOTOS` and fails if the situation changes. Recommended: either add a "tessa" catalog entry plus `mobile/assets/profiles/tessa.png` and a loader line (an owner decision about a new fictional person and an AI-generated photo), or delete the file after approval.
- The mock-profile seeder still creates three accounts with the known password `password123` on local databases (`backend/db.js`, `seedMockProfiles`); acceptable only because it is now refused on hosted databases. Planned: P9-01 (explicit `SEED_DEV_DATA`).
- New live demos use private, expiring rooms with one-use guest links. Legacy shared demo credentials are refused. Historical rows are left in place for the operator to review using the production cleanup runbook. Expired rooms are purged on startup and during the backend cleanup cycle, so physical deletion can wait until a sleeping service wakes up.


## D. Migrations 004 and 005

Retired: archived to `backend/ops/local-dev-cleanup/` (content unchanged), never read by the migration runner, numbers reserved. Hosted data is cleaned only by the owner through `PRODUCTION_CLEANUP_RUNBOOK.md`. See `DATABASE_MIGRATIONS.md` §3.1.

## E. Reliability and scale

- Socket.IO, single-use socket tickets and presence counts live in process memory: run **one** backend instance. Planned: P9-06.
- Background work is an in-process `setInterval` (media expiry, every 30 s). On Render's free plan the service sleeps; nothing reliable runs while asleep. Planned: P5-01.
- Production monitoring, alerting, backups and restore drills are not set up or verified. Planned: Phase 9.
- Rate limiting is per IP (and per email+IP for failed logins); no per-account limits. Planned: P2-11.
- Profile and chat photos live in PostgreSQL (`BYTEA`); videos are accepted for stories (25 MB, 60 s) without any processing. Decision Q11 says video stories stay disabled until secure processing exists — **this is not yet enforced in code**; planned P7-07.

## F. Verification gaps

- No native (Android/iOS) build, device or push test has been run; nothing here claims native compatibility. The Phase 1 onboarding flow was driven only on the **web** build against a local backend (photo upload through the API because a file picker cannot be automated). Web behaviour was checked only on the Expo development server in the in-app browser and by a successful static export.
- No Chrome/Firefox/Safari matrix, no responsive audit, no screen-reader pass.
- Email delivery (Resend) and real Google OAuth are untested.
- The chat attachment sheet, `chat-thread.tsx` changes and the story timer change were checked by type-check and lint only; they were not exercised interactively (the offline demo has no conversations to open).
- Mobile unit tests cover encryption only. Planned: see the test strategy in `IMPLEMENTATION_PLAN.md` §5.
- Phase 0 and Release Gate A ran on Node v24.16.0. **In Phase 1 the backend unit and integration suites, `tsc`, lint and the web export were also run under Node 22.23.5** (obtained through npm) and passed; the GitHub workflow itself has still not run.

## G. Dependency vulnerabilities

Reported, not fixed (fixing needs breaking upgrades, which Phase 0 forbids). Numbers and details are in `TEST_REPORT.md` and `PHASE_00_COMPLETION_REPORT.md`: mobile has 1 critical and 17 high advisories in production dependencies (Expo/React Native tooling and client libraries); backend has 2 moderate (`express`/`qs`).
