# Dateza — Code-Verified Feature Inventory (`UPG-00`)

Every feature below is classified against the actual codebase (`backend/`, `mobile/`, `admin/`) as of `2026-12-28`, explicitly distinguishing real implementation from `README.md` or historical documentation claims.

**Status Legend:**
- **Implemented** — Backend, client, auth/authorization, failure handling, and automated tests exist and work.
- **Partially implemented** — Core plumbing exists, but significant gaps, platform breakages, or missing flows remain.
- **Implemented but unverified** — Code exists, but requires external credentials, native device hardware, or hosted environment testing not yet executed.
- **Disabled** — Explicitly feature-flagged off or rendered non-interactive in UI.
- **Missing** — Not built in backend or client.
- **Blocked by external dependency** — Cannot be verified/completed without third-party account, device, or paid infrastructure.

---

## 1. Authentication, Accounts & Eligibility

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| Email/Password Registration & Sign-In | **Implemented** | Core auth (`README.md`) | `backend/auth.js:57-170`, `backend/passwords.js` (bcrypt 12, complexity rules, dummy hash timing defense), `mobile/app/auth/sign-in.tsx`, `create-account.tsx`. |
| Web Cookie Session + CSRF | **Implemented** | Same-origin proxy & HttpOnly cookie (`README.md:23`) | `backend/session.js:41-60`, `mobile/vercel.json:10-13`, `mobile/lib/api.ts:78-93` (`HttpOnly`, `SameSite=Lax`, `X-Requested-With: dateza`, `Origin` check). |
| Native Bearer Session (SecureStore) | **Implemented but unverified** | SecureStore bearer tokens (`README.md:23`) | `mobile/lib/tokenStore.ts:40-74`, `backend/session.js:41-48`. Covered by backend API tests; **no physical Android/iOS device verification**. |
| Session Revocation (`token_version`, `logout-all`) | **Partially implemented** | Server-side session revocation (`SECURITY_REVIEW.md`) | REST tokens revoked immediately via `token_version` (`backend/session.js:93`), **but active Socket.IO connections are NOT disconnected** on password change/reset/`logout-all` (`backend/accountSecurity.js:183-222`; see `RISK-02`). |
| Email Verification (OTP) | **Implemented but unverified** | Verification flow (`docs/implementation/SECURITY_CHECKLIST.md`) | Real 6-digit HMAC OTP (`backend/accountSecurity.js:103-138`, `mobile/app/auth/verify-code.tsx`). **Unverified with live Resend**; disabled by default in `render.yaml` (`RESEND_API_KEY`/`MAIL_FROM` unset; `RISK-09`). |
| Forgot / Reset Password | **Partially implemented** | Password reset supported (`mobile/app/profile/help-center.tsx:13`) | Backend `/api/auth/password-reset/{request,confirm}` works when mail is configured (`backend/accountSecurity.js:140-189`), **but broken on Web**: `mobile/app/auth/forgot-password.tsx:27-33` navigates only inside `Alert.alert` `onPress` (`RISK-05`). |
| Change Password | **Partially implemented** | Supported (`mobile/app/profile/change-password.tsx`) | Works on backend (`backend/accountSecurity.js:191-216`); post-success `Alert.alert` redirect fails on Web (`change-password.tsx:45-47`); row also shown in demo mode (`profile.tsx:104`). |
| Google OAuth | **Partially implemented** | OAuth with PKCE (`docs/implementation/SECURITY_CHECKLIST.md`) | Backend PKCE + state + one-time code exchange implemented (`backend/oauth.js`), **but Web client explicitly throws** (`mobile/lib/store.ts:577-579`) while buttons stay clickable on Web; **unverified against live Google OAuth**. |
| Facebook / Apple Sign-In | **Disabled / Blocked by external dependency** | Deferred | Facebook button disabled (`mobile/app/auth/get-started.tsx:126-135`); Apple Sign-In blocked by lack of Apple Developer account. |
| Account Eligibility & 18+ Age Gate | **Implemented** | Adult-only enforcement | `backend/eligibility.js`, `backend/age.js` (byte-identical to `mobile/lib/age.js`), `backend/onboarding.js:194-210`. Verified by unit & integration tests. |
| Self-Service Account Deletion & Data Export | **Missing** | Noted unbuilt in `mobile/app/profile/privacy-policy.tsx:31` | `pending_deletion`/`deleted` status enums exist in DB (`006_account_state.sql`), but no member-facing delete/export endpoints or UI exist. |

---

## 2. Onboarding, Profiles & Discovery

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| Multi-Step Server-Driven Onboarding | **Implemented** | Onboarding wizard | `backend/onboarding.js`, `mobile/app/profile-setup/*`, `mobile/lib/onboardingStore.ts`. Minor dead orphan: `profile-setup/height.tsx`. |
| Profile Editing & Photo Management | **Partially implemented** | Edit Profile (`README.md`) | `backend/auth.js:243` (`POST /api/auth/complete-setup`), `backend/images.js`, `mobile/app/profile/edit-profile.tsx`. Removed/deleted profile images remain orphaned in Postgres and publicly downloadable (`RISK-11`); Web `Alert.alert` save redirect broken. |
| Discovery Swipe Deck & Filters | **Implemented** | Discovering profiles (`README.md`) | `backend/profiles.js:41-104`, `backend/discoveryFields.js` (age, city, language, intention, gender), `mobile/components/SwipeDeck.tsx`, `DiscoveryFilterDialog.tsx`. UI bug: `SwipeDeck.tsx:215` hardcodes `"Online Now"` on all cards (`RISK-14`). |
| Intelligent Reciprocal Recommendations | **Missing** | Target objective (not yet built) | Discovery currently sorts by `is_online DESC, created_at DESC` (`backend/profiles.js:90`) with static filters and hardcoded `match_percent` on fixtures; no compatibility scoring, activity freshness, reciprocity, or collaborative/content ranking. |
| Likes You Feed | **Implemented** | Likes view | `backend/profiles.js:107-137`, `mobile/app/(tabs)/likes.tsx`. Minor inconsistency: `likes.tsx:99` counts matched users in header badge while tab bar filters them out. |
| Explore Tab | **Partially implemented** | Discovery browse | `mobile/app/(tabs)/explore.tsx` only client-filters already-loaded `profiles` array (no server search endpoint or pagination). |
| Search Screen (`/search`) | **Partially implemented (Fake UI)** | Search bar on Home tab | `mobile/app/search.tsx` is a non-functional mockup: local-only match filter, non-tappable rows, fake on-screen QWERTY keyboard with `showSoftInputOnFocus={false}`, dead buttons (`RISK-12`). |

---

## 3. Matching, Real-Time Messaging & E2EE

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| Concurrent Mutual Matching | **Implemented** | Transactional `ON CONFLICT` matching (`README.md:20`) | `backend/swipes.js:44-136` with `lockPair()`, unique `(user_a, user_b)`, post-commit `match_created` emit. Verified by integration & E2E tests. |
| Persistent Real-Time 1-on-1 Chat | **Implemented** | Socket.IO + Postgres persistence (`README.md:21`) | `backend/matches.js:141-306`, `backend/realtime.js`, `mobile/app/chat-thread.tsx`. Idempotent `client_id`, cursor pagination (`before`/`limit`), read receipts (`messages_read`), online presence (`status_change`). |
| Chat "Groups" Tab | **Disabled / Placeholder** | Shown in Chat UI | `mobile/app/(tabs)/chat.tsx:11,93-96,146-163` renders a `"Groups"` filter tab that ignores the filter and displays all 1-on-1 chats (`RISK-13`). |
| End-to-End Encryption (Text, Swipe Notes, Chat Photos) | **Implemented** | Undocumented in `README.md`; specified in `docs/superpowers/specs/2026-12-28-end-to-end-encryption-design.md` | `@noble` X25519 + HKDF-SHA256 + ChaCha20-Poly1305 with key commitments (`mobile/lib/e2ee/*`, `backend/encryptionKeys.js`, `backend/messageEnvelope.js`). 120-bit recovery codes, TOFU, 60-digit safety numbers, single-message franking on report. Verified by unit + integration tests. Gaps: web `localStorage` keys survive `401` (`RISK-07`), heap `memo` not cleared on `stop()`, no forward secrecy. |
| Typing Indicators | **Missing** | Noted missing in `VALIDATION_REPORT.md:133` | No typing socket events on backend or mobile. |
| Ephemeral Chat Photos (12h TTL) | **Implemented** | Ephemeral media | Encrypted `application/octet-stream` stored in `ephemeral_media` (`backend/media.js`), purged every 30s, `media_expired` socket event. |
| Ephemeral Stories / Statuses (12h TTL) | **Partially implemented** | Stories strip on Home | Real `/api/media?purpose=story` + `/api/stories` + `stories_changed` (`backend/media.js:118-148`), **but** production UI exposes `"Test with Premium Presets"` & arbitrary URL uploader (`mobile/app/(tabs)/index.tsx:514-580`), Web delete broken via `Alert.alert`, and `Range` video reads load full 25 MB blob into Node RAM (`RISK-03`, `RISK-05`, `RISK-08`). |
| Private Photo Albums (Per-Match Sharing) | **Implemented** | Share & revoke private albums (`README.md:15,22`) | `backend/privatePhotos.js`, `017_private_photos.sql`, `mobile/components/PrivatePhoto*.tsx`. Hold-to-unblur viewer, live `private_photos_changed` revocation, evidence retention on open report. Explicitly not E2EE. |

---

## 4. Communication Extensions (AI, Multilingual, Voice, Calls)

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| AI-Assisted Communication (Icebreakers / Writing Help) | **Missing** | Target objective | No AI endpoints, models, or UI on `main`/`HEAD`. *(Note: an untouched separate git worktree `feature/ai-writing-help` exists locally.)* |
| Multilingual Communication / Translation / App i18n | **Disabled / Missing** | Language row in Profile | Profile spoken-language preference exists (`015_discovery_filters.sql`), but UI `"Language"` setting is dimmed `"Not available yet"` (`mobile/app/(tabs)/profile.tsx:107`), and no message translation exists. |
| Encrypted Voice Messaging | **Disabled** | Not claimed in README | `FEATURES.voiceMessages = false` (`mobile/lib/features.ts:11`); dead `<Mic />` button stub in `chat-thread.tsx:428-432`. No recording, encryption, audio upload, or playback pipeline. |
| Audio & Video Calling (WebRTC) | **Disabled** | Not claimed in README | `FEATURES.calls = false` (`mobile/lib/features.ts:10`); `app/call/audio.tsx` & `video.tsx` redirect to chat and contain hardcoded "Elena" Unsplash mockups with dead buttons. Zero WebRTC, signaling, STUN, or TURN code. |

---

## 5. Notifications

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| In-App Notification Center & Settings | **Partially implemented (Uncommitted WIP)** | `help-center.tsx` references Profile > Notifications | In current uncommitted working tree: `mobile/lib/notificationStore.ts`, `notificationState.ts`, `NotificationBanner.tsx`, `app/notifications.tsx`, `app/profile/notifications.tsx`, `BottomTabBar` badges, and `like_received` socket event (`backend/swipes.js:126`). Stored locally in `AsyncStorage` only (not server-synced; like timestamps are synthetic `Date.now() - 60_000`). On clean `origin/main` (`e2ec9ac`), notification settings are disabled and Home bell dot is hardcoded `true`. |
| Push Notifications (Expo Push / FCM / APNs / Web Push) | **Missing** | Target objective | No `expo-notifications`, no device token table/API, no Web Push Service Worker / VAPID keys, no background delivery queue. |

---

## 6. Safety, Moderation & Admin Dashboard

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| Block, Unmatch & Member Reporting | **Implemented** | Server-enforced block/unmatch (`README.md:22`) | `backend/memberSafety.js`, `backend/safetyRoutes.js`, `014_member_safety.sql`, `mobile/components/SafetyActions.tsx`. Transactionally ends matches, revokes private shares, emits `connection_removed`, supports E2EE single-message key reveal. |
| Staff Admin Dashboard & Report Queue | **Implemented** | Not mentioned in `README.md`; specified in `2026-12-28-admin-panel-design.md` | Standalone Vite SPA (`admin/`), `/api/admin/*` (`backend/admin/`), `020_admin.sql`. Separate `admin_users` + RFC 6238 TOTP + `SameSite=Strict` sessions + append-only `audit_events` + `moderator`/`admin` RBAC + suspend/ban/reinstate with immediate socket disconnect. Verified by unit + integration tests; no admin frontend tests. |
| Intelligent Safety / Content Moderation | **Missing** | Target objective | Manual staff review only; no automated spam/scam/harassment risk signals, image safety checks, or rate/behavioral anomaly scoring. |
| Member Suspension Notice / Appeals | **Missing** | Not claimed | Suspended/banned users get generic `401` on auth (`session.js:88-90`) with no reason/expiry notice or appeal flow. *(Untouched worktree `feature/suspension-notice` exists locally.)* |

---

## 7. Demo Mode & Operations / Infrastructure

| Feature | Status | README / Docs Claim | Actual Code Evidence |
| --- | --- | --- | --- |
| Two-Device Live Demo (Isolated Rooms) | **Implemented (with DoS & mutation risks)** | Hero feature (`README.md:5-17`, `docs/PRODUCTION_DEMO.md`) | `backend/demo.js`, `backend/demoAudience.js`, `016_private_demo_rooms.sql`, `018_demo_partner.sql`. Room-scoped isolation works well, **but** writes 2.47 MB `BYTEA` per unauthenticated call into production Postgres with no global room cap (`RISK-01`), and `onboarding.js` omits `is_demo` guard (`RISK-10`). |
| Offline Demo Mode | **Implemented** | Device-local demo | `mobile/app/demo.tsx`, `mobile/lib/demoData.ts` — fully offline, never hits backend. |
| Production Deployment (Vercel + Render + Neon) | **Implemented (Free-Tier Bottlenecks)** | `render.yaml`, `mobile/vercel.json`, `admin/vercel.json` | Single Render free-tier web service (512 MB RAM, sleeps on idle, wipes in-memory rate limits/sockets) + Neon Postgres storing all binary media blobs + Vercel static hosting/rewrites. |
| Observability (Metrics, Tracing, Alerting) | **Missing** | Structured JSON logs only | `backend/logger.js` writes JSON logs to stdout; `/healthz` and `/readyz` exist. No Prometheus metrics, Grafana dashboards, error tracking (Sentry), or slow-query alerts. |
| Native Android & iOS Builds | **Blocked by external dependency** | Documented open (`README.md:62`, `KNOWN_LIMITATIONS.md`) | `mobile/eas.json` configured, but no Android/iOS device E2E test execution or Apple Developer credentials recorded. |
