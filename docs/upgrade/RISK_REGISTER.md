# Dateza — Risk Register (`UPG-00`)

All risks below are independently verified from source files and local test execution on `2026-12-28`. Every item includes code-level evidence, file/line location, impact, proposed remediation, and assigned upgrade phase (`UPG-01`–`UPG-12`).

---

## Summary Counts

| Severity | Count | Risk IDs |
| --- | ---: | --- |
| **Critical** | 1 | `RISK-01` |
| **High** | 8 | `RISK-02` – `RISK-09` |
| **Medium** | 10 | `RISK-10` – `RISK-19` |
| **Low** | 6 | `RISK-20` – `RISK-25` |

---

## Critical Risks

### `RISK-01` — Unauthenticated Production DB Exhaustion & Event-Loop Blocking via Demo Room Creation
- **Severity:** Critical
- **Evidence:** `POST /api/auth/demo` is enabled in production (`render.yaml:36`, `DEMO_LOGIN_ENABLED: "true"`). Each unauthenticated call (rate-limited only to 20/15m per IP, no global room cap) synchronously calls `fs.readFileSync()` on `backend/public/profiles/ivy-tennis.png` (**2,469,201 bytes**) *inside an open Postgres transaction*, inserting a full 2.47 MB `BYTEA` duplicate into `private_photos` plus ~24 `profiles` rows and ~46 `swipes` rows retained for 24h.
- **File & Code Location:** `backend/demo.js:14-20, 114-118, 149-158`; `render.yaml:20, 36`; `backend/config.js:33-39`.
- **Potential Impact:** A single IP can write ~49.4 MB every 15 minutes (~4.74 GB / 24h) into production Neon Postgres (free tier limit 0.5 GB), causing full production outage while blocking the Node event loop and holding DB pool connections during synchronous file I/O.
- **Proposed Remediation:** Enforce a strict global cap on active `demo_rooms` (e.g., 50 rooms) and shorter default TTL (e.g., 2–4h); load static sample image once at startup or serve via a shared static asset reference rather than duplicating 2.47 MB `BYTEA` per room; optionally isolate demo traffic to a dedicated demo database/service.
- **Relevant Upgrade Phase:** `UPG-01` (Security, Privacy & Baseline Hardening) + `UPG-10` (Scalable Storage & Infrastructure).

---

## High Risks

### `RISK-02` — Active WebSocket Sessions Survive Password Change, Password Reset, `logout-all` & OAuth Takeover
- **Severity:** High
- **Evidence:** `password-reset/confirm`, `change-password`, `logout-all`, and `memberForGoogle` increment `profiles.token_version` to revoke REST credentials, **but none call `disconnectUser(io, userId)`**. Already-connected Socket.IO clients stay subscribed to `user:<id>` without re-checking `token_version`.
- **File & Code Location:** `backend/accountSecurity.js:183-186, 207-210, 220-222`; `backend/oauth.js:244-248`; `backend/index.js:194-201` (contrast with `backend/accountStatus.js:39` and `backend/admin/accounts.js:38`).
- **Potential Impact:** A compromised device or attacker tab with an open WebSocket continues receiving real-time `new_message`, `match_created`, `like_received`, `messages_read`, and `status_change` events even after the victim resets their password or clicks log out everywhere.
- **Proposed Remediation:** Call `disconnectUser(req.app.get("socketio"), userId)` after transaction commit in all four flows so clients must re-authenticate with a valid token/ticket.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-03` — Unthrottled Heavy `BYTEA` Reads & Full-Blob Memory Loads on Video `Range` Requests
- **Severity:** High
- **Evidence:** `/api/images` and `/api/media` are mounted *before* `apiLimiter` (`backend/index.js:93-94` vs `:126`), leaving `GET /api/images/:id` (public, up to 5 MB) and `GET /api/media/:id` (up to 25 MB) completely unthrottled. On HTTP `Range` requests, `GET /api/media/:id` executes `SELECT e.*` to load the entire up-to-25 MB blob into Node heap before slicing `media.data.subarray(start, end + 1)`.
- **File & Code Location:** `backend/index.js:93-94, 126`; `backend/images.js:85-106`; `backend/media.js:69-93`.
- **Potential Impact:** Concurrent video streaming (which issues dozens of range requests) or public `GET /api/images/:id` floods can OOM the 512 MB Render Node process and exhaust the 10-connection Postgres pool (`PG_POOL_MAX=10`).
- **Proposed Remediation:** Short-term (`UPG-01`): add read rate limiting to `/api/images` and `/api/media`, and use Postgres `substring(e.data FROM $start FOR $len)` for `Range` slices. Long-term (`UPG-10`): migrate binary media off Postgres to S3-compatible object storage with short-lived signed URLs.
- **Relevant Upgrade Phase:** `UPG-01` (immediate guard) & `UPG-10` (object storage migration).

### `RISK-04` — Single-Instance In-Memory State Blocks Scaling & Resets Rate Limits on Sleep
- **Severity:** High
- **Evidence:** Socket.IO uses the default in-memory adapter; online presence (`socketCounts`), single-use socket tickets (`usedTickets`), and all 10+ `express-rate-limit` stores live only in Node RAM. Boot resets all `profiles.is_online = false`. Render runs on `plan: free` which sleeps on idle.
- **File & Code Location:** `backend/index.js:56-62, 228, 254, 264`; `backend/session.js:176`; `backend/admin/routes.js:35-40`; `render.yaml:20`.
- **Potential Impact:** Horizontal scaling causes split-brain WebSocket delivery, reusable socket tickets across instances, and broken presence. On Render free tier, idle restarts wipe all brute-force rate-limit counters and pause 30s ephemeral media/demo cleanup.
- **Proposed Remediation:** Introduce Redis (`@socket.io/redis-adapter`, shared rate-limit store, `SET NX EX` for `usedTickets`, distributed presence & BullMQ/locked scheduled cleanup) and move production off sleeping free tier.
- **Relevant Upgrade Phase:** `UPG-10`.

### `RISK-05` — React Native Web `Alert.alert` Callbacks Break Password Reset, Story Deletion & Save Redirects
- **Severity:** High
- **Evidence:** On React Native Web, `Alert.alert` button `onPress` callbacks do not execute interactively. Critical flows place navigation and destructive actions exclusively inside `Alert.alert` callbacks.
- **File & Code Location:** `mobile/app/auth/forgot-password.tsx:27-33` (blocks navigating to `/auth/reset-password`); `mobile/app/(tabs)/index.tsx:247-273` (blocks story deletion and freezes story timer paused); `mobile/app/profile/edit-profile.tsx:58-60`; `mobile/app/profile/change-password.tsx:45-47`; error alerts in `chat-thread.tsx:167,180`, `explore.tsx:31`, `likes.tsx:86`.
- **Potential Impact:** Web users cannot complete password recovery or delete posted stories, and receive silent failures on errors.
- **Proposed Remediation:** Replace `Alert.alert` dialogs with the existing cross-platform `ConfirmSheet` component or inline status/error banners and direct router navigation.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-06` — Untracked `mobile/lib/supabase.ts` Will Break Clean-Install TypeScript Builds + 2 Critical / 24 High Prod CVEs
- **Severity:** High
- **Evidence:** Untracked `mobile/lib/supabase.ts:3` imports `@supabase/supabase-js` (absent from `mobile/package.json`); local `tsc --noEmit` passes only because of a leftover `node_modules/@supabase/supabase-js`. Separately, `npm run audit:report` (2026-12-28) reports **40 production vulnerabilities in `mobile` (2 critical, 21 high)** and **4 production vulnerabilities in `backend` (0 critical, 3 high)**.
- **File & Code Location:** `mobile/lib/supabase.ts:3, 29-30`; `mobile/package.json`; `backend/package-lock.json`; `mobile/package-lock.json`; `scripts/audit-report.js:32` (also omits `admin/`).
- **Potential Impact:** Any clean `npm ci` + `tsc --noEmit` in CI will fail if `supabase.ts` is committed; unresolved critical/high dependency advisories increase supply-chain and runtime exposure.
- **Proposed Remediation:** Delete `mobile/lib/supabase.ts` (and unused `backend/_inspect.js`); triage and patch backend/mobile critical & high advisories via controlled lockfile upgrades; add `admin` to `scripts/audit-report.js`.
- **Relevant Upgrade Phase:** `UPG-01` (hygiene & backend CVEs) & `UPG-11` (dependency hardening & CI gates).

### `RISK-07` — E2EE Keys Persist in Web `localStorage` on `401` Expiry & Plaintexts Remain in JS Heap on Logout
- **Severity:** High
- **Evidence:** On web, E2EE private keys and recovery codes are stored as plaintext JSON in `window.localStorage` (`mobile/lib/e2ee/vault.ts:44-59`). `clearSessionLocal()` only calls `forgetKeys()` for demo users (`mobile/lib/store.ts:207-208`), leaving real users' keys in `localStorage` if their cookie expires (`401`). Additionally, module-level `memo.texts` and `memo.privateKeys` in `mobile/lib/e2ee/index.ts:190-196` are never cleared in `stop()`.
- **File & Code Location:** `mobile/lib/e2ee/vault.ts:44-59`; `mobile/lib/store.ts:207-208`; `mobile/lib/e2ee/index.ts:112, 190-196`; `mobile/vercel.json:19-35` (no CSP header on web app to mitigate XSS against `localStorage`).
- **Potential Impact:** Any XSS vulnerability or shared browser user can extract a member's permanent E2EE private keys and recovery code (decrypting all historical and future messages because there is no forward secrecy).
- **Proposed Remediation:** Clear `memo` maps inside `useEncryption.stop()`; clear web `localStorage` keys on `401` when `codeSaved` is true (or migrate to non-extractable WebCrypto/IndexedDB + strict CSP header in `mobile/vercel.json`); document forward-secrecy roadmap.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-08` — Production Story Modal Exposes Demo Presets & Arbitrary External URL Fetcher
- **Severity:** High
- **Evidence:** `mobile/app/(tabs)/index.tsx:26-40, 216-240, 514-580` renders `"Test with Premium Presets"` (hardcoded Unsplash/Mixkit URLs) and `"Upload via Media URL"` for real production accounts. `addStory` fetches arbitrary pasted URLs client-side and swallows errors via `console.error`.
- **File & Code Location:** `mobile/app/(tabs)/index.tsx:26-40, 216-240, 514-580`.
- **Potential Impact:** Violates truthful production UX, causes silent CORS failures on web, and permits untrusted arbitrary URL fetches from native clients.
- **Proposed Remediation:** Restrict preset/URL story helpers strictly to `isDemo` (offline demo) or remove them; surface upload errors visibly in the UI.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-09` — Production Email Verification Disabled by Default When Mail Provider Is Unconfigured
- **Severity:** High
- **Evidence:** `render.yaml:42-43` omits `RESEND_API_KEY` and `MAIL_FROM`, so `backend/config.js:46-52` defaults `requireEmailVerification` to `false` in production.
- **File & Code Location:** `backend/config.js:41-52`; `render.yaml:42-43`.
- **Potential Impact:** Attackers can register unverified/disposable or squatted email addresses and immediately access all dating and chat features; password recovery returns `503`.
- **Proposed Remediation:** Configure Resend credentials in production Render environment and enforce `REQUIRE_EMAIL_VERIFICATION=true` (keep explicit dev override only).
- **Relevant Upgrade Phase:** `UPG-01` (code/config audit) + Owner Ops Credential Gate.

---

## Medium Risks

### `RISK-10` — Demo Accounts Can Mutate Preconfigured Profiles via `/api/onboarding/:step`
- **Severity:** Medium
- **Evidence:** `POST /api/auth/complete-setup` blocks `req.account.is_demo` (`backend/auth.js:244`), and `POST /api/images` blocks `is_demo` (`backend/images.js:64`), but `backend/onboarding.js:35, 337-354` has no `is_demo` check.
- **File & Code Location:** `backend/onboarding.js:35, 337-354`.
- **Potential Impact:** A live demo participant can alter or wipe their demo persona's name, bio, interests, or photo array (`[]`) in the DB.
- **Proposed Remediation:** Reject `req.account.is_demo` with `403` on all write routes in `backend/onboarding.js` and add a regression test.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-11` — Orphaned Public Profile Photos Never Deleted After Removal or Account Deletion
- **Severity:** Medium
- **Evidence:** `images.owner_id` uses `ON DELETE SET NULL` (`backend/db_init.sql:93`). Removing a photo from `profiles.photos` or deleting an account never deletes the row from `images`, leaving bytes publicly downloadable forever at `GET /api/images/:id` (`immutable`, 1-year cache).
- **File & Code Location:** `backend/db_init.sql:91-98`; `backend/images.js:85-106`; `backend/auth.js:243`; `backend/onboarding.js:264`.
- **Potential Impact:** Privacy/GDPR right-to-erasure violation and unbounded Postgres storage bloat (up to 250 MB/user).
- **Proposed Remediation:** Purge unreferenced owned `images` rows when photos are removed from a profile and when an account is deleted; add scheduled orphan GC.
- **Relevant Upgrade Phase:** `UPG-01` & `UPG-10`.

### `RISK-12` — Non-Functional / Fake `/search` Screen Reachable From Home Tab
- **Severity:** Medium
- **Evidence:** Home tab search bar routes to `mobile/app/search.tsx`, which disables native keyboards (`showSoftInputOnFocus={false}`), renders a fake QWERTY overlay with dead buttons (`Shift`, `123`, `Smile`, `Mic`, `See All`, `MoreHorizontal`), non-pressable result rows, and `"Send"` calling `handleBack()`.
- **File & Code Location:** `mobile/app/(tabs)/index.tsx:359`; `mobile/app/search.tsx:39-61, 111, 121, 168-223`.
- **Potential Impact:** Violates Section 4.5 (truthful functionality) and breaks basic user expectation of searching profiles or chats.
- **Proposed Remediation:** Replace with a real server-backed or cleanly navigable chat/profile search using native keyboard input, or route directly to an upgraded Explore search.
- **Relevant Upgrade Phase:** `UPG-02` (Smart Recommendations & Discovery).

### `RISK-13` — Placeholder `"Groups"` Tab in Chat & Broken Google OAuth Button on Web
- **Severity:** Medium
- **Evidence:** `mobile/app/(tabs)/chat.tsx:11, 93-96, 146-163` renders `"Groups"` tab that shows all 1-on-1 chats unchanged. `mobile/lib/store.ts:577-579` throws on `signInWithGoogle` when `IS_WEB`, yet Google buttons remain clickable on web (`sign-in.tsx:180`, `create-account.tsx:231`, `get-started.tsx:111`).
- **File & Code Location:** `mobile/app/(tabs)/chat.tsx:11, 93-96, 146-163`; `mobile/lib/store.ts:577-579`; `mobile/app/auth/{sign-in,create-account,get-started}.tsx`.
- **Potential Impact:** Dead/misleading controls in primary navigation and auth screens.
- **Proposed Remediation:** Remove `"Groups"` tab until group messaging is designed; hide/disable Google OAuth on web or implement web OAuth redirect flow.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-14` — Hardcoded `"Online Now"` Badge & Unchecked `match_percent` on `SwipeDeck` Cards
- **Severity:** Medium
- **Evidence:** `mobile/components/SwipeDeck.tsx:213-216` renders the green `"Online Now"` indicator unconditionally for every profile; line `194` renders `{profile.match_percent}% Match` without checking if `match_percent` is defined.
- **File & Code Location:** `mobile/components/SwipeDeck.tsx:194, 213-216`.
- **Potential Impact:** Displays false online presence and `"undefined% Match"` for real members whose profile has no `match_percent`.
- **Proposed Remediation:** Gate `"Online Now"` on `Boolean(profile.is_online)` and display real computed compatibility scores only when provided by the recommendation engine.
- **Relevant Upgrade Phase:** `UPG-02`.

### `RISK-15` — Missing Database Indexes on Hot Queries & Unpruned Auxiliary Tables
- **Severity:** Medium
- **Evidence:** Missing indexes: `user_blocks(blocked_id, blocker_id)`, `audit_events(target_id, id DESC)`, `profiles` filter columns (`lower(city)`, `languages` GIN, `birthdate`, `relationship_intention`), `ephemeral_media(match_id)`, `private_photos(deleted_at) WHERE deleted_at IS NOT NULL`. Tables `auth_codes` and `admin_sessions` have no pruning job; `db_init.sql:40-61` executes a full `matches` `GROUP BY` scan on every boot.
- **File & Code Location:** `backend/migrations/002`, `003`, `014`, `015`, `017`, `020`; `backend/db_init.sql:40-61`.
- **Potential Impact:** Query latency degrades linearly as user/block/report volume grows; auxiliary tables grow indefinitely.
- **Proposed Remediation:** Add targeted indexes via additive migration `021+`; add periodic retention cleanup for expired `auth_codes`, `admin_sessions`, and OAuth rows; remove redundant boot-time duplicate-match scan.
- **Relevant Upgrade Phase:** `UPG-10`.

### `RISK-16` — E2EE Backup Clobbering Without Optimistic Lock & 25 MB Pre-Check Buffering on Chat Images
- **Severity:** Medium
- **Evidence:** `PUT /api/keys/me` overwrites `encryption_backups.backup` unconditionally when `public_key === current` without checking a previous backup hash/version. `POST /api/media?purpose=chat` uses `express.raw({ limit: "25mb" })` before rejecting chat images `> 5 MB`.
- **File & Code Location:** `backend/encryptionKeys.js:72-83`; `backend/media.js:36, 43`.
- **Potential Impact:** A concurrent/stale client or hijacked session can overwrite a member's recovery backup; chat upload endpoint accepts 25 MB payloads into memory before rejecting them.
- **Proposed Remediation:** Require `previous_backup_hash` / optimistic version on backup updates; enforce `Content-Length` / per-purpose size limits before buffering.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-17` — `mobile` Notification Edge Cases & Local-Only Delivery (No Push Infrastructure)
- **Severity:** Medium
- **Evidence:** In uncommitted notification WIP: `store.ts:1163-1186` can emit a live banner for a `closedMatches` thread; `recordSwipe` (`store.ts:787`) skips `withMedia()` on `activeMatch.match.other_user`; `notificationStore.ts:331` assigns synthetic `Date.now() - 60_000` to all likes; `likes.tsx:99` counts matched users in header badge; `_layout.tsx:60-74` re-subscribes `expireMedia` on every store mutation. Additionally, no Expo Push / FCM / APNs / Web Push exists for background delivery.
- **File & Code Location:** `mobile/lib/store.ts:787, 1163-1186`; `mobile/lib/notificationStore.ts:331`; `mobile/app/(tabs)/likes.tsx:99`; `mobile/app/_layout.tsx:60-74`.
- **Potential Impact:** Users receive zero alerts when the app/browser tab is closed; minor UI badge and timestamp drift while open.
- **Proposed Remediation:** Fix client edge cases & return real `swipes.created_at` timestamps; implement server-persisted notification preferences, device push token registration, and background push delivery queue.
- **Relevant Upgrade Phase:** `UPG-08` (Push Notifications & Account Alerting).

### `RISK-18` — Admin Security & Operational Gaps (Proxy Rate-Limit Bucket, No Step-Up TOTP, `TRUNCATE` Bypass)
- **Severity:** Medium
- **Evidence:** Admin traffic hops Vercel -> Render (`trustProxy = 1`), potentially collapsing `req.ip` across all staff into one `addressLimiter` bucket. `ban` and `reinstate` do not require fresh TOTP step-up. `audit_events` trigger blocks `UPDATE`/`DELETE` but not `TRUNCATE`. `admin/src/api.ts` has no fetch timeout; no admin frontend tests exist.
- **File & Code Location:** `backend/admin/routes.js:35-40, 104-106`; `backend/migrations/020_admin.sql:35-41`; `admin/src/api.ts:41-55`.
- **Potential Impact:** One staff login error burst can lock out other staff behind Vercel; compromised active admin session can ban without fresh 2FA; Render cold starts hang admin UI indefinitely.
- **Proposed Remediation:** Add request timeout + error UX in `admin/src/api.ts`, add step-up TOTP for destructive admin actions, restrict DB role `TRUNCATE` privilege on `audit_events`, and add admin frontend smoke tests.
- **Relevant Upgrade Phase:** `UPG-07` (Safety, Moderation & Admin Hardening) & `UPG-11`.

### `RISK-19` — `expo lint` Skips `mobile/lib` & `mobile/test` + Relaxed TLS on Supabase URLs
- **Severity:** Medium
- **Evidence:** `expo lint --max-warnings 0` passes (0 warnings), while direct `eslint . --max-warnings 0` reveals 3 errors in `mobile/test/e2ee.test.mjs` (`Buffer` undefined) and 3 warnings in `mobile/lib/{demoData,privatePhotos,store}.ts`. Separately, `backend/db.js:16-18` sets `ssl: { rejectUnauthorized: false }` when `DATABASE_URL` contains `supabase.co`/`supabase.com`.
- **File & Code Location:** `mobile/eslint.config.js`; `mobile/lib/{demoData.ts:25, privatePhotos.ts:63, store.ts:21}`; `mobile/test/e2ee.test.mjs:34,42,45`; `backend/db.js:16-18`.
- **Potential Impact:** Lint defects in `mobile/lib` silently slip past CI; Supabase deployments would skip TLS certificate verification.
- **Proposed Remediation:** Fix ESLint config and the 6 issues so full-repo lint passes; require CA verification instead of `rejectUnauthorized: false`.
- **Relevant Upgrade Phase:** `UPG-01` & `UPG-11`.

---

## Low Risks

### `RISK-20` — `ITSAppUsesNonExemptEncryption: false` Likely Outdated After E2EE Addition
- **Severity:** Low (App Store compliance risk on iOS release)
- **Evidence:** `mobile/app.json:14` still declares `"ITSAppUsesNonExemptEncryption": false` after `@noble` X25519 + ChaCha20-Poly1305 E2EE was added.
- **File & Code Location:** `mobile/app.json:14`.
- **Potential Impact:** App Store Connect submission review rejection or compliance misstatement.
- **Proposed Remediation:** Review Apple export compliance classification before any TestFlight/App Store release.
- **Relevant Upgrade Phase:** `UPG-12` (Release Readiness).

### `RISK-21` — Host Header Trust When `PUBLIC_BASE_URL` Is Unset & README/Render URL Mismatch
- **Severity:** Low
- **Evidence:** `backend/demo.js:135` and `backend/oauth.js:116` fall back to `req.get("host")` when `PUBLIC_BASE_URL` is unset (`render.yaml` does not set it). `README.md:7` links to `real-time-chat-app-tau-six.vercel.app` while `render.yaml:37` sets `CORS_ORIGIN` to `real-time-chat-app-mobile-nu.vercel.app`.
- **File & Code Location:** `backend/demo.js:135`; `backend/oauth.js:116`; `render.yaml:37`; `README.md:7`.
- **Potential Impact:** Misconfigured reverse proxy could poison generated OAuth/demo URLs; README demo link may hit CORS mismatch.
- **Proposed Remediation:** Set `PUBLIC_BASE_URL` explicitly in `render.yaml` and reconcile canonical Vercel URL in `README.md`.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-22` — Profile-ID Existence Oracle on `POST /api/safety/blocks` & Login Per-IP Stuffing Headroom
- **Severity:** Low
- **Evidence:** `backend/safetyRoutes.js:26` queries `profiles WHERE id = $1 AND is_demo = false` without `candidateSql`, returning `200` for banned/deleted/incomplete IDs vs `404` for unknown IDs. `POST /api/auth/login` limits by `${email}|${ip}` (10/15m) so one IP rotating emails gets `authLimiter`'s 100/15m.
- **File & Code Location:** `backend/safetyRoutes.js:26`; `backend/auth.js:35-43`; `backend/index.js:109-116`.
- **Potential Impact:** Minor ID enumeration and elevated credential-stuffing rate per IP.
- **Proposed Remediation:** Normalize block responses and add a tighter per-IP failed-login limiter.
- **Relevant Upgrade Phase:** `UPG-01`.

### `RISK-23` — Dead `matches.expires_at` Column & Unvalidated `NOT VALID` Check Constraints
- **Severity:** Low
- **Evidence:** `matches.expires_at` is set to `now() + 24h` on match creation (`backend/swipes.js:90`, `backend/matches.js:117`) but never read or enforced. Migrations `001` and `006` left `CHECK ... NOT VALID` constraints unvalidated.
- **File & Code Location:** `backend/db_init.sql:36`; `backend/swipes.js:90`; `backend/matches.js:117`; `backend/migrations/001`, `006`.
- **Potential Impact:** Misleading schema semantics; existing rows not checked against constraints.
- **Proposed Remediation:** Either implement explicit match expiration semantics or document/retire the column; run `VALIDATE CONSTRAINT` in a verified migration.
- **Relevant Upgrade Phase:** `UPG-10`.

### `RISK-24` — Direct JWT Secret Reuse for OTP HMAC & Minor Admin Session/Audit Edge Cases
- **Severity:** Low
- **Evidence:** `backend/accountSecurity.js:27` uses raw `config.jwtSecret` for OTP HMAC instead of an HKDF-derived subkey; `admin/session.js:63` does not clear expired `dateza_staff` cookie on 401; `admin/reports.js:84-89` logs `photo_viewed` before confirming photo exists.
- **File & Code Location:** `backend/accountSecurity.js:27`; `backend/admin/session.js:63`; `backend/admin/reports.js:84-89`.
- **Potential Impact:** Key-separation hygiene and minor audit log inaccuracy on concurrent photo purge.
- **Proposed Remediation:** Derive domain-separated OTP HMAC key via HKDF-SHA256; clear expired staff cookies on 401; verify photo existence before logging view.
- **Relevant Upgrade Phase:** `UPG-01` & `UPG-07`.

### `RISK-25` — Stray Debug/Orphan Artifacts & Client Polish Debt
- **Severity:** Low
- **Evidence:** Untracked `backend/_inspect.js` dumps profile emails; `mobile/app/profile-setup/height.tsx` is an orphaned legacy screen; `mobile/app/onboarding.tsx:18-27` duplicates slides 2 & 3; `mobile/app/(tabs)/index.tsx:332,379` references unloaded `"Outfit-Bold"` font and external `pravatar.cc` fallback; `chat-thread.tsx:266` hardcodes demo Elena photo path; `profile.tsx:104` displays Change Password in demo mode; `mobile/app/call/{audio,video}.tsx` contain dead hardcoded mockups; CI only runs `node --check index.js` and skips `test:e2e`.
- **File & Code Location:** Listed inline above.
- **Potential Impact:** Codebase confusion, broken demo/fallback edge cases, and lower CI signal.
- **Proposed Remediation:** Clean up orphan/debug files in `UPG-01`, replace call stubs in `UPG-06`, and expand CI checks in `UPG-11`.
- **Relevant Upgrade Phase:** `UPG-01`, `UPG-06`, `UPG-11`.
