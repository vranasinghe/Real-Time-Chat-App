# Dateza — Master Upgrade Plan (`UPG-00` through `UPG-12`)

This plan sequences the transformation of Dateza into a secure, intelligent, scalable, portfolio-grade cross-platform dating and real-time communication platform. It builds incrementally on the verified `origin/main` baseline (`e2ec9ac69313e2fcf65e54f160e27bc6d5843073`), uses the dedicated **`UPG-00`–`UPG-12`** namespace (zero collision with historical `Phase 0`–`Phase 10`), and starts all new SQL migrations at **`021_...`**.

**Execution Rule:** Execute strictly one phase at a time. Never auto-advance to the next phase without owner sign-off on the prior phase's completion report and acceptance gate.

---

## Phase Overview & Dependency Map

| Phase | Branch Name | Primary Objective | Risks Addressed | Migrations | External Dependencies / Gates |
| --- | --- | --- | --- | --- | --- |
| **UPG-00** | *(audit only)* | Baseline audit, feature inventory, as-is architecture, risk register, master plan | Baseline | None | None (**Complete**) |
| **UPG-01** | `upgrade/01-security-privacy` | Security, privacy, Web parity, demo DoS hardening & repo hygiene | `RISK-01`, `02`, `03` (guard), `05`, `06`, `07`, `08`, `09`, `10`, `11`, `13`, `16`, `19`, `21`, `22`, `24`, `25` | `021_security_hardening.sql` (if needed) | Optional: Resend creds for live email verification |
| **UPG-02** | `upgrade/02-smart-recommendations` | Intelligent reciprocal profile recommendation engine, real search & discovery ranking | `RISK-12`, `14` | `022_recommendation_signals.sql` | None (pure Postgres + deterministic/interpretable ML scoring) |
| **UPG-03** | `upgrade/03-realtime-messaging` | Real-time chat reliability, typing indicators, delivery states, message search/reply, media polish | `RISK-17` (partial) | `023_messaging_enhancements.sql` | None |
| **UPG-04** | `upgrade/04-ai-communication` | Privacy-preserving AI-assisted communication (icebreakers, reply suggestions, profile bio feedback) | Privacy/E2EE compliance (§4.4) | `024_ai_consent_and_quotas.sql` | **Approval gate:** managed AI provider API key OR local/self-hosted model |
| **UPG-05** | `upgrade/05-multilingual` | App i18n (localization framework) & opt-in on-device/consented message translation | Disabled Language setting | `025_language_preferences.sql` | Optional translation provider approval (with E2EE consent boundary) |
| **UPG-06** | `upgrade/06-voice-and-calling` | Encrypted voice messaging (E2EE audio clips) + real WebRTC 1-on-1 audio/video calling | Dead `call/` & voice stubs (`RISK-25`) | `026_voice_and_calls.sql` | **External gate:** STUN/TURN server (e.g., Metered/Coturn/Cloudflare Calls) + native dev builds (`expo-dev-client`) for mobile WebRTC |
| **UPG-07** | `upgrade/07-safety-moderation` | Intelligent safety triage signals (metadata/behavioral + consented content checks), admin hardening, member suspension notice & appeals | `RISK-18`, `24` | `027_safety_intelligence_appeals.sql` | Human-in-the-loop invariant (AI never auto-bans) |
| **UPG-08** | `upgrade/08-push-notifications` | Server-backed notification preferences, persisted notification feed, Expo Push (FCM/APNs) & Web Push (VAPID/Service Worker) | `RISK-17` | `028_push_notifications.sql` | **External gate:** Expo Push / FCM / APNs creds + VAPID keys; physical device for native push verification |
| **UPG-09** | `upgrade/09-account-lifecycle-privacy` | Self-service account deletion (grace period + hard purge), GDPR data export archive, profile photo GC & retention enforcement | `RISK-11`, `20` | `029_account_lifecycle_retention.sql` | None |
| **UPG-10** | `upgrade/10-scalable-architecture` | Redis integration (Socket.IO adapter, shared rate-limits, tickets, presence), BullMQ durable jobs, S3/R2 object storage migration, DB indexing | `RISK-01`, `03`, `04`, `15`, `23` | `030_scale_indexes_and_storage.sql` | **External gate:** Managed Redis + S3/R2 bucket credentials |
| **UPG-11** | `upgrade/11-devops-observability-qa` | Prometheus metrics + Grafana dashboards, CI hardening (E2E in CI, full lint, dependency audit policy, admin tests), load & security test suite | `RISK-06`, `18`, `19`, `25` | None | Optional Grafana Cloud / hosted Prometheus |
| **UPG-12** | `upgrade/12-release-readiness` | Cross-platform release gate (Web + Android + iOS verification, export compliance, runbooks, portfolio architecture showcase & final docs) | `RISK-20` | None | **External gate:** Android/iOS test devices + EAS / Apple Developer account for iOS |

---

## Detailed Phase Scope & Rollback Strategy

### `UPG-01` — Security, Privacy, Web Parity & Baseline Hardening
- **Scope:**
  1. Reconcile working tree cleanly on `upgrade/01-security-privacy`; delete untracked `mobile/lib/supabase.ts` and `backend/_inspect.js`.
  2. Fix `RISK-01`: Cap active `demo_rooms`, cache/share sample demo image instead of `fs.readFileSync` + 2.47 MB `BYTEA` duplication per room.
  3. Fix `RISK-02`: Call `disconnectUser(io, userId)` on password change, password reset, `logout-all`, and OAuth account takeover.
  4. Fix `RISK-03` (immediate guard): Add read rate-limiting to `/api/images` & `/api/media`, replace full-row `SELECT e.*` on `Range` requests with SQL `substring(...)`, enforce 5 MB limit for chat images before buffering 25 MB.
  5. Fix `RISK-05`, `08`, `13`: Replace Web-broken `Alert.alert` flows (`forgot-password`, story delete, edit-profile, change-password) with cross-platform `ConfirmSheet`/inline UI; remove/demo-gate story presets & URL uploader; remove fake `"Groups"` chat tab; disable/fix Google OAuth button on web.
  6. Fix `RISK-07`, `16`: Clear E2EE in-memory `memo` on `stop()`; harden web `401` key cleanup; add CSP header in `mobile/vercel.json`; add optimistic concurrency check for `encryption_backups` updates.
  7. Fix `RISK-10`, `11`, `19`, `21`, `22`, `24`: Block `is_demo` writes in `onboarding.js`; delete unreferenced profile `images` on update; fix `db.js` Supabase TLS config; set `PUBLIC_BASE_URL` in `render.yaml` and fix README URL; derive HKDF subkey for OTP HMAC; fix full ESLint config & 6 lint issues; add `admin` to `audit-report.js`.
- **Recovery / Rollback:** Purely additive/guard changes; git revert of feature branch restores exact `e2ec9ac` behavior with zero destructive DB changes.

### `UPG-02` — Intelligent Reciprocal Profile Recommendations & Real Search
- **Scope:**
  1. Replace static `is_online DESC, created_at DESC` discovery sort with an **interpretable reciprocal recommendation scorer**:
     - Two-sided preference compatibility (age, gender, looking_for, city, languages, relationship intention).
     - Shared interest similarity (weighted Jaccard / TF-IDF interest overlap).
     - Activity freshness & profile completeness signals (no appearance/protected-attribute inference — strictly forbidden by §4.4).
     - Reciprocal likelihood & diversity/cold-start exploration boost, returning a truthful `match_percent` + concise human-readable compatibility reasons ("Both into Hiking & Coffee").
  2. Fix `SwipeDeck.tsx` hardcoded `"Online Now"` and `undefined% Match` (`RISK-14`).
  3. Replace fake `/search` screen (`RISK-12`) with real keyboard-enabled search across matches and Explore profiles.
- **Recovery / Rollback:** Feature-flagged ranking mode (`DISCOVERY_RANKER=reciprocal|chronological`) so fallback to SQL chronological ordering is instant without schema rollback.

### `UPG-03` — Real-Time Messaging & Experience Polish
- **Scope:**
  1. Real-time typing indicators (`typing_start` / `typing_stop` throttled over Socket.IO to match partner).
  2. Delivery status indicators (`sending` -> `sent` -> `delivered` -> `seen`), message reply/quote references (preserving E2EE AAD binding), and client-side search within decrypted loaded thread.
  3. Match expiry decision (`matches.expires_at` either enforced cleanly or documented/retired).
- **Recovery / Rollback:** Additive socket events and optional nullable columns (`reply_to_message_id`) maintain backward compatibility with older clients.

### `UPG-04` — Privacy-Preserving AI-Assisted Communication
- **Scope:**
  1. **Zero server-side analysis of E2EE conversations** (§4.4).
  2. **Public-profile icebreakers:** Generate conversation openers using only *public* profile fields (bio, interests, relationship intention) with explicit AI labeling.
  3. **Opt-in reply / tone coaching:** Runs strictly on explicit user tap with informed consent disclosure; transmits only the single user-selected draft or single decrypted message snippet (never full thread history), zero retention on backend, rate-limited per user, and cleanly degrades when AI provider is unconfigured.
- **Recovery / Rollback:** Gated behind `AI_ASSIST_ENABLED` feature flag; disabling removes endpoints/UI cleanly with zero impact on core chat.

### `UPG-05` — Multilingual Communication & App Localization
- **Scope:**
  1. Enable **Profile > Language** with structured i18n (`i18next` or lightweight typed locale dictionary) for core app chrome (starting with English + 2–3 target languages).
  2. Opt-in on-demand message translation inside `chat-thread.tsx`: decrypts on device, requires explicit user consent before sending a single selected message to translation provider (or on-device translation where available), displays translated text inline alongside original with clear indicator.
- **Recovery / Rollback:** Locale defaults to `en`; translation button gated behind `TRANSLATION_ENABLED`.

### `UPG-06` — Encrypted Voice Messaging & WebRTC Audio/Video Calling
- **Scope:**
  1. **Encrypted Voice Messages:** Record audio (`expo-av` / web `MediaRecorder`), encrypt audio bytes client-side with the existing E2EE per-media ChaCha20-Poly1305 scheme, upload as `application/octet-stream` via `/api/media`, decrypt & play with waveform/duration UI, enable `FEATURES.voiceMessages = true`.
  2. **1-on-1 Audio & Video Calling:** Remove fake hardcoded "Elena" mockups (`app/call/audio.tsx`, `video.tsx`); implement real Socket.IO call signaling (`call_offer`, `call_answer`, `call_ice`, `call_end`, `call_reject`), ephemeral TURN credential minting endpoint, WebRTC peer connection (Web native `RTCPeerConnection`; native via `react-native-webrtc` + Expo dev build), call state machine & call history log. Keep `FEATURES.calls` gated by TURN availability on platforms where verified.
- **Recovery / Rollback:** Independent feature flags (`FEATURES.voiceMessages`, `FEATURES.calls`) and additive `call_sessions` table.

### `UPG-07` — Intelligent Safety, Content Moderation & Admin Hardening
- **Scope:**
  1. Automated **non-punitive risk signals** (metadata/velocity spam & scam heuristics, rapid duplicate bio/link detection, mass-swipe anomalies) that **flag and prioritize reports for human staff review** — AI/heuristics NEVER auto-ban.
  2. Admin hardening (`RISK-18`): TOTP step-up confirmation for `ban`/`reinstate`, admin `api.ts` timeout & retry UX, audit log viewer & member search screen, photo-hide UI action, admin frontend tests.
  3. Member suspension notice (truthful standing view on sign-in with expiry timestamp) and structured appeal submission queue.
- **Recovery / Rollback:** Risk scoring runs asynchronously / additively (`risk_signals` table); moderation falls back to existing manual queue if disabled.

### `UPG-08` — Push Notification Delivery & Unified Alerting
- **Scope:**
  1. Server-persisted per-account notification preferences (`notification_preferences` table) synced across devices + real server-tracked `swipes.created_at` timestamps for likes.
  2. Device push token registration (`POST/DELETE /api/notifications/tokens`) supporting **Expo Push** (iOS/Android) and **Web Push** (Service Worker + VAPID keys) with privacy-preserving payloads (never putting plaintext E2EE message bodies into push provider payloads when preview is disabled or encrypted!).
  3. Reconcile and finalize the in-app notification center, live banners, and tab badges (`RISK-17`), fixing `closedMatches` and `withMedia` bugs.
- **Recovery / Rollback:** Additive tables and routes; push delivery failures never block message persistence or Socket.IO delivery.

### `UPG-09` — Account Lifecycle, GDPR Data Export & Retention
- **Scope:**
  1. Self-service account deletion workflow (`pending_deletion` with configurable grace window -> irreversible purge of profile, photos, swipes, messages, keys, and tokens while retaining anonymized legal/safety audit records as required).
  2. Member data export (`GET /api/account/export`) returning structured JSON of member-owned data (never exposing other users' private data or raw passwords).
  3. Automated retention cleanup for expired `auth_codes`, `admin_sessions`, `oauth_*`, and orphaned `images`.
- **Recovery / Rollback:** Deletion uses two-stage grace period (`pending_deletion` -> `deleted`) allowing cancellation during grace period.

### `UPG-10` — Scalable Backend Architecture (Redis, Queue, Object Storage, DB Indexing)
- **Scope:**
  1. Additive migration adding all missing hot-path indexes (`RISK-15`) and validating `NOT VALID` constraints (`RISK-23`).
  2. Redis integration (`REDIS_URL`, graceful single-instance fallback in local dev/unit tests): `@socket.io/redis-adapter`, shared rate-limit store, atomic single-use `usedTickets`, distributed presence, and BullMQ durable job queue for push delivery, media cleanup, and retention jobs.
  3. S3-compatible object storage adapter (Cloudflare R2 / AWS S3 / local MinIO for dev) with short-lived presigned URLs for profile photos, private photos, ephemeral media, and voice clips — eliminating Postgres `BYTEA` storage and 25 MB heap spikes (`RISK-03`, `04`).
- **Recovery / Rollback:** Dual-read storage abstraction (checks object storage key first, falls back to legacy Postgres `BYTEA` row during migration) so zero existing media breaks on rollback.

### `UPG-11` — DevOps, Observability & QA Automation
- **Scope:**
  1. Prometheus `/metrics` endpoint (authenticated/internal) tracking HTTP latency histograms, socket connection counts, DB pool stats, queue depth, and error rates + versioned Grafana dashboard JSON.
  2. CI/CD upgrades (`.github/workflows/ci-cd.yml`): syntax-check all backend `.js` files, run `test:e2e` in CI, fix full `mobile` ESLint coverage, add `admin/` tests and include `admin/` in `audit-report.js`, add strict vulnerability threshold gate for critical production CVEs.
  3. Automated load/stress script (k6 or Autocannon) validating concurrent matching, messaging, and media streaming against a local stack.
- **Recovery / Rollback:** Additive CI jobs and metrics middleware; zero behavioral impact on app routes.

### `UPG-12` — Cross-Platform Release Readiness & Portfolio Polish
- **Scope:**
  1. Verify Web + Android + iOS builds (documenting any unavailable hardware/Apple credentials strictly as `BLOCKED`).
  2. Review iOS `ITSAppUsesNonExemptEncryption` (`RISK-20`), bundle splitting for Web (`4.61 MB` entry), and production runbooks.
  3. Reconcile `README.md`, `API_REFERENCE.md`, and final architecture/benchmark portfolio documentation with verified test evidence.
- **Recovery / Rollback:** Documentation and release verification only.
