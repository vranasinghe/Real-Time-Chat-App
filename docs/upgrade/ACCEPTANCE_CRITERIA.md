# Dateza — Master Acceptance Criteria (`UPG-00` through `UPG-12`)

Every upgrade phase must pass **all** global invariants plus its phase-specific acceptance gates before reporting `PASS`. Any gate requiring unavailable external credentials, hardware, or paid services must be marked **`BLOCKED`** — never faked or skipped silently.

---

## Global Invariants (Required on Every Phase `UPG-01`–`UPG-12`)

1. **Zero Regression on Existing Suites:**
   - `npm run test:backend` (unit) — 100% pass, exit 0.
   - `npm run test:integration` (local throwaway PG) — 100% pass, exit 0.
   - `npm run test:e2e` (isolated local stack) — 100% pass, exit 0.
   - `npm --prefix mobile test` — 100% pass, exit 0.
   - `npm --prefix mobile run typecheck` — 0 errors.
   - `npm --prefix mobile run lint -- --max-warnings 0` — 0 errors, 0 warnings.
   - `npm --prefix admin run build` — 0 errors.
   - `npm run build:web` — exports cleanly, exit 0.
2. **Route Protection Inventory:** Every new Express route is registered in `backend/test/eligibility.test.js` with its explicit tier (`public` / `session` / `adult` / `eligible` / `staff` / `admin`) and verified by negative auth tests (`401`/`403`).
3. **Migration Safety:** Every new migration uses sequential numbering `>= 021`, passes `backend/test/dbSafety.test.js`, applies cleanly from scratch on throwaway PostgreSQL, and never touches production data.
4. **E2EE & Privacy Invariant:** Server never receives plaintext private messages, private keys, or recovery codes (except commitment-verified single-message safety reports). No external AI call transmits unconsented E2EE conversation history.
5. **Truthful Platform Reporting:** Web success never certifies Android/iOS; every native-sensitive Expo API change cites Expo SDK `v54.0.0` docs.

---

## Phase-Specific Acceptance Gates

### `UPG-00` — Baseline Audit *(Completed 2026-12-28)*
- [x] Baseline commit (`e2ec9ac69313e2fcf65e54f160e27bc6d5843073`) and local `HEAD` (`c102cf2`) + dirty working tree recorded.
- [x] CI workflow and run #49 baseline recorded.
- [x] Existing local test suites executed against isolated local PG 18 with exact counts & exit codes.
- [x] Feature inventory, as-is architecture, risk register, master plan, and acceptance criteria authored in `docs/upgrade/`.
- [x] Zero application source files modified; zero production data touched.

### `UPG-01` — Security, Privacy, Web Parity & Baseline Hardening
- [ ] `POST /api/auth/demo` enforces global active-room cap and performs zero synchronous `fs.readFileSync` / 2.47 MB `BYTEA` duplication per room; verified by unit & integration tests.
- [ ] Password change, password reset, `logout-all`, and OAuth takeover immediately disconnect active Socket.IO sessions; verified by live socket integration test.
- [ ] `GET /api/images/:id` & `GET /api/media/:id` have read rate-limiting; video `Range` requests read only the requested byte slice from DB; chat image uploads > 5 MB fail without buffering 25 MB.
- [ ] `PATCH /api/onboarding/:step` rejects `is_demo` accounts (`403`); verified by integration test.
- [ ] Forgot-password flow, story deletion, edit-profile, and change-password work end-to-end on Web with zero `Alert.alert` callback traps.
- [ ] E2EE `memo` clears on `useEncryption.stop()`; web `401` clears local keys safely; CSP header present in `mobile/vercel.json`; backup updates enforce optimistic concurrency.
- [ ] Fake `"Groups"` tab removed; story preset/URL upload hidden in production; untracked `mobile/lib/supabase.ts` and `backend/_inspect.js` removed; full ESLint passes on `mobile/lib` & `mobile/test` with 0 errors/warnings.

### `UPG-02` — Intelligent Reciprocal Recommendations & Real Search
- [ ] Reciprocal ranking algorithm scores candidates using two-sided preferences, shared interests, activity freshness, and profile completeness — with zero facial/protected-attribute inference.
- [ ] API returns real computed `match_percent` (0–100) and concise compatibility reasons; `SwipeDeck.tsx` displays accurate `is_online` and computed match score (never hardcoded `"Online Now"` or `"undefined%"`).
- [ ] Unit tests verify scoring determinism, reciprocity symmetry, cold-start handling, and demographic/blocked/demo isolation.
- [ ] `/search` screen replaced with real native-keyboard search navigating directly to profiles/chats; zero fake keyboard or dead buttons.

### `UPG-03` — Real-Time Messaging Enhancements
- [ ] Throttled typing indicators (`typing_start`/`typing_stop`) delivered strictly to active match participants; outsiders rejected.
- [ ] Message reply/quote references work cleanly with E2EE envelopes without weakening AAD authentication.
- [ ] Local decrypted thread search works across loaded messages without leaking plaintext to server.
- [ ] Integration tests verify typing authorization, reply persistence, and zero regression on idempotency/read receipts.

### `UPG-04` — Privacy-Preserving AI-Assisted Communication
- [ ] Public-profile icebreakers use only non-private profile fields and label suggestions as AI-assisted.
- [ ] Opt-in draft/reply assistance requires explicit user consent modal before sending a single selected snippet; zero full-history upload; zero server persistence of submitted plaintext; per-user rate limit enforced.
- [ ] Clean fallback/disabled UI when AI provider credentials are absent (no fake hardcoded AI responses).
- [ ] External provider live integration tested if key supplied, else marked `BLOCKED` with deterministic adapter contract tests passing.

### `UPG-05` — Multilingual Communication & Localization
- [ ] `Profile > Language` works and persists user UI locale across reloads; core navigation, auth, chat, and settings render cleanly in English + added locales.
- [ ] On-demand message translation decrypts on device, requires explicit user consent before external translation, and displays original + translated text clearly.
- [ ] Unit tests verify locale fallback, missing-key safety, and E2EE consent gating.

### `UPG-06` — Encrypted Voice Messaging & WebRTC Audio/Video Calling
- [ ] Voice recording, client-side ChaCha20-Poly1305 encryption, `/api/media` upload, decryption, and playback work end-to-end with 12h expiry; server cannot read audio bytes.
- [ ] Hardcoded "Elena" call mockups completely removed.
- [ ] Socket.IO WebRTC signaling (`offer`, `answer`, `ice`, `end`, `reject`) enforces active-match authorization and rejects outsiders/blocked/unmatched users.
- [ ] Real two-tab WebRTC audio/video call verified on Web with STUN/TURN; native Android/iOS calling tested on real dev-build hardware or explicitly marked `BLOCKED` if devices/TURN unavailable.

### `UPG-07` — Intelligent Safety, Content Moderation & Admin Hardening
- [ ] Automated spam/scam/velocity risk signals attach triage scores to `user_reports` for human staff prioritization; automated rules **never** suspend or ban accounts without staff action.
- [ ] Admin `ban` and `reinstate` enforce fresh TOTP step-up verification; `admin/src/api.ts` enforces request timeouts; admin frontend test suite passes.
- [ ] Suspended members see a truthful suspension notice with expiry timestamp and can submit a structured appeal reviewed in the admin panel.
- [ ] Integration tests verify RBAC, append-only audit logging, step-up TOTP replay rejection, and appeal lifecycle.

### `UPG-08` — Push Notification Delivery & Unified Alerting
- [ ] Per-account notification preferences persisted in PostgreSQL (`GET/PUT /api/notifications/preferences`) and synced across web/native sessions.
- [ ] Device push token registration (`POST/DELETE /api/notifications/tokens`) enforces session ownership and cleans up invalid/revoked tokens on logout or expiry.
- [ ] E2EE privacy preserved in push payloads (no plaintext E2EE message bodies sent to FCM/APNs/Web Push).
- [ ] Web Push (Service Worker + VAPID) verified locally when keys configured; Expo Push (FCM/APNs) verified on physical device or explicitly marked `BLOCKED` without device/credentials.
- [ ] Real `swipes.created_at` returned for likes; `closedMatches` banner bug and `recordSwipe` media URL normalization fixed and tested.

### `UPG-09` — Account Lifecycle, Data Export & Retention
- [ ] Self-service account deletion enters `pending_deletion`, immediately disconnects active sockets, hides profile from discovery/likes, allows cancellation within grace window, and purges personal data + orphaned `images` on finalization.
- [ ] Member data export (`GET /api/account/export`) returns authenticated member's own data only (zero password hashes, zero other members' private data).
- [ ] Scheduled retention cleanup prunes expired `auth_codes`, `admin_sessions`, `oauth_*`, and unreferenced `images`.

### `UPG-10` — Scalable Backend Architecture
- [ ] Hot-path DB indexes added via migration and verified with `EXPLAIN` plans on local PG.
- [ ] Redis adapter (`@socket.io/redis-adapter`), shared rate-limiting, atomic `usedTickets`, and BullMQ jobs verified against local Redis instance (with graceful single-instance fallback documented).
- [ ] S3-compatible object storage adapter verified (upload, short-lived signed read, delete/expiry, dual-read fallback for legacy Postgres `BYTEA` rows).
- [ ] Multi-process backend test proves real-time message delivery and single-use socket tickets work across 2 Node instances.

### `UPG-11` — DevOps, Observability & QA Automation
- [ ] Authenticated `/metrics` endpoint exposes HTTP latency, socket counts, DB pool health, and queue metrics; Grafana dashboard JSON committed.
- [ ] GitHub Actions CI syntax-checks all backend `.js` files, executes `test:e2e`, enforces full `mobile` ESLint (including `lib/` & `test/`), runs `admin` tests, and audits `backend`, `mobile`, and `admin`.
- [ ] Local load test script executes against isolated stack and records real throughput/latency/memory numbers (zero fabricated metrics).

### `UPG-12` — Release Readiness & Portfolio Finalization
- [ ] Web, Android, and iOS checklists executed and honestly recorded (`PASS` or `BLOCKED` with exact reason).
- [ ] iOS `ITSAppUsesNonExemptEncryption` reviewed and documented; Web bundle size audited and optimized.
- [ ] `README.md`, `API_REFERENCE.md`, and final portfolio summary accurately match every shipped feature and verified test count.
