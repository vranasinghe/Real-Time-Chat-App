# UPG-08 — Push Notifications & Durable Background Jobs: Test Report

- **Phase:** `UPG-08` (Push Notifications and Durable Background Jobs)
- **Branch:** `upgrade/08-notifications-jobs`
- **Base Commit:** `c102cf2586a06f323c016e76d2fdeddaac969d9a` (uncommitted working tree covering UPG-01 through UPG-08)
- **Runtime:** Node.js `v24.16.0` on Windows, isolated local throwaway PostgreSQL 18 on `127.0.0.1:54329` (no production database touched)

---

## 1. Automated Verification Summary

| Command | Scope | Result | Counts | Duration | Exit Code |
| --- | --- | --- | --- | --- | --- |
| `npm run test:backend` | Backend unit tests, DB safety, route eligibility policy, E2EE, recommendations, voice, AI, safety, UPG-08 notifications | **PASS** | **125 / 125** | `2.99s` | `0` |
| `npm run test:integration` | Full 10-suite integration test run + all 26 active migrations (`001`–`003`, `006`–`028`) against throwaway PostgreSQL 18 | **PASS** | **119 / 119** | `2m13s` (`113.39s` tests) | `0` |
| `npm run test:e2e` | Local chat & images end-to-end regression suite | **PASS** | **18 / 18** (`10` chat + `8` images) | `20s` | `0` |
| `npm --prefix mobile test` | Mobile unit suites (`e2ee`, `e2ee-account`, `notificationState`, `messaging`, `voice`, `aiHelpers`, `scamCheck`, `notificationLinks`) | **PASS** | **35 / 35** | `0.86s` | `0` |
| `npm --prefix mobile run typecheck` | TypeScript strict typecheck (`tsc --noEmit`) | **PASS** | `0` errors | `15s` (with mobile test) | `0` |
| `npm --prefix mobile run lint -- --max-warnings 0` | Expo lint across mobile workspace | **PASS** | `0` errors, `0` warnings | `25s` | `0` |
| `.\node_modules\.bin\eslint.cmd . --max-warnings 0` (in `mobile/`) | Full ESLint check across all mobile files | **PASS** | `0` errors, `0` warnings | `32s` | `0` |
| `npm --prefix admin run build` | Admin Vite + TypeScript production build | **PASS** | `0` errors | `442ms` | `0` |
| `npm run build:web` | Expo SDK 54 static web export (`dist/`, including `/notifications`, `/profile/notifications`, and `dist/sw-push.js`) | **PASS** | `50` static routes | `1m1s` | `0` |

---

## 2. UPG-08 §8 Requirement Verification Matrix

| # | Required Test Scenario | Automated Test Location | Verified Behavior | Status |
| --- | --- | --- | --- | --- |
| 1 | **Duplicate events** | `backend/test/notifications.integration.test.js` (§4) | Calling `enqueueNotification` twice with the same `dedupeKey` persists exactly one `notifications` row and one `notification_outbox` row (`ON CONFLICT (dedupe_key) DO NOTHING`; second call returns `null`). | **PASS** |
| 2 | **Failed provider delivery** | `backend/test/notifications.test.js`, `backend/test/notifications.integration.test.js` (§6) | Mock Expo Push HTTP `503` returns `retryable_error`; outbox transitions `processing -> pending` with exponential backoff (`5s * 2^(n-1)`, capped at `30m`), logs traceable `notification_delivery_attempts` rows, and transitions to `dead_letter` after `max_attempts`. | **PASS** |
| 3 | **Worker restart / crash recovery** | `backend/test/notifications.integration.test.js` (§7) | An outbox row stuck in `status = 'processing'` with `locked_by = 'crashed-worker'` and `locked_at = NOW() - 10 minutes` is reclaimed atomically (`FOR UPDATE SKIP LOCKED`) by a new worker and delivered cleanly. | **PASS** |
| 4 | **Multiple devices & token refresh** | `backend/test/notifications.integration.test.js` (§1, §5) | Registering iOS + Android devices creates two active `push_devices` rows; re-registering the same `(user_id, provider, push_token)` updates metadata/timestamps in place (same device ID); batch delivery fans out across active devices; `DeviceNotRegistered` (`invalid_token`) disables only the stale Android device after its first failure while iOS stays active. | **PASS** |
| 5 | **Logout cleanup** | `backend/test/notifications.integration.test.js` (§9) & `mobile/lib/store.ts` | `POST /api/auth/logout-all` disables all active `push_devices` rows for the member (`disabled_at IS NOT NULL`); client `signOut()` unregisters the current push device before clearing auth state. | **PASS** |
| 6 | **Blocked user** | `backend/test/notifications.integration.test.js` (§8) | Blocking an actor immediately hides existing notifications from that actor in `GET /api/notifications`, and pending outbox items from the blocked actor are transitioned to `status = 'skipped'` (`last_error = 'actor_blocked'`) at delivery time. | **PASS** |
| 7 | **Stale credentials** | `backend/test/notifications.integration.test.js` (§9) | A bearer token issued prior to `POST /api/auth/logout-all` receives `401` on `GET /api/notifications`. | **PASS** |
| 8 | **Unauthorized notification retrieval / mutation** | `backend/test/notifications.integration.test.js` (§3) & `backend/test/eligibility.test.js` | Carol cannot mark Bob's notification read (`404`); every `/api/notifications/*` endpoint is explicitly registered in the route authorization/eligibility policy table (`eligibility.test.js`). | **PASS** |
| 9 | **Deep links** | `backend/test/notifications.test.js`, `mobile/test/notificationLinks.test.mjs`, `mobile/public/sw-push.js` | Server `sanitizeDeepLink` and client `parseNotificationDeepLink` accept only authorized internal routes (`/chat-thread?matchId=...`, `/(tabs)/likes`, `/profile/privacy-account`, `/notifications`) and fall back safely for `https://`, `javascript:`, `/admin/*`, and path traversal (`../../`). | **PASS** |
| 10 | **Notification privacy (E2EE)** | `backend/test/notifications.test.js`, `backend/test/notifications.integration.test.js` (§2) | Default `notification_preferences.show_previews = FALSE`; sending a message with body `TOP_SECRET_PRIVATE_MESSAGE_987654` produces generic copy in both `notifications` and `notification_outbox` — database inspection verifies zero occurrences of message plaintext, attachment keys, or private photo data. | **PASS** |
| 11 | **Standalone background worker** | `backend/test/notifications.integration.test.js` (§10) | `runSingleWorkerCycle("standalone-test-worker")` executes and records `status = 'ok'` in `background_job_runs` for all 4 durable job categories: `notification_outbox`, `expired_media_cleanup`, `expired_demo_cleanup`, and `retention_purge` (including closed report evidence past `evidence_expires_at`). | **PASS** |
| 12 | **Platform validation** | `backend/test/notifications.integration.test.js` (§1) | Registering `platform = 'web'` with `provider = 'expo'` is rejected with `400`; Expo Push is native-only per Expo SDK 54 documentation. | **PASS** |

---

## 3. Defects Found and Resolved During Testing

1. **Shared throwaway database queue isolation (`notifications.integration.test.js`):**
   - **Observed:** First run of `npm run test:integration` failed `118 / 119` (`assert.ok(batch1.delivered >= 1)` at `notifications.integration.test.js:177`) because earlier integration suites sharing the throwaway database had inserted >25 `pending` rows into `notification_outbox` for users with no registered push devices, filling the `LIMIT 25` batch ahead of Bob's rows.
   - **Fix:** Marked pre-existing rows from earlier suites as `prior_suite_cleanup` in `test.before()`, and verified Bob's delivery attempts across the batch (asserting iOS received `sent` and the stale Android device received exactly one `invalid_token` before being automatically disabled and omitted from subsequent notifications).
   - **Re-verification:** `npm run test:integration` passed **119 / 119** (`exit 0`).

---

## 4. Explicitly Blocked / Unverified External Criteria

In strict compliance with Master Specification §4.5 and §4.6, the following external-environment criteria are recorded as **BLOCKED** (not claimed as tested):

1. **Physical iOS / Android Push Delivery (Foreground & Background) — `BLOCKED`:**
   - Requires physical iOS/Android devices (or Apple/Google push-capable dev builds), EAS project ID (`EXPO_PROJECT_ID`), APNs credentials, FCM v1 service account key, and setting `EXPO_PUSH_ENABLED=true`.
   - `ExpoPushProvider` HTTP payload formatting, `ok` receipts, `DeviceNotRegistered` token pruning, and `503` retryability are verified against a local HTTP test server in `backend/test/notifications.test.js`; end-to-end APNs/FCM transport over the public internet awaits owner-provisioned credentials and physical devices.
2. **Live Browser Web Push Transport (RFC 8291 / VAPID) — `BLOCKED`:**
   - Requires provisioned VAPID keypair (`WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`), HTTPS deployment origin (or localhost browser push session), and integrating the `web-push` RFC 8291 encryption library when enabled.
   - Currently `WebPushProvider` fails closed (`status: 'skipped'`, `errorCode: 'provider_not_configured'`), while the Service Worker (`mobile/public/sw-push.js` -> exported to `mobile/dist/sw-push.js`), VAPID config endpoint (`GET /api/notifications/push-config`), device registration API, and client registration flow (`mobile/lib/pushRegistration.ts`) are implemented and verified by unit/integration/build checks.
3. **Production Separate Render Background Worker Deployment — `BLOCKED`:**
   - `backend/worker.js` and `npm --prefix backend run worker` are implemented and verified locally via `runSingleWorkerCycle`, but provisioning a live Render Background Worker service (`dateza-worker`) requires owner deployment authorization (forbidden during implementation phases per §4.2).
