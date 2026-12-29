# UPG-08 — Push Notifications & Durable Background Jobs: Completion Report

- **Phase:** `UPG-08` (Push Notifications and Durable Background Jobs)
- **Overall Status:** **PASS** (all automated backend, integration, E2E, mobile, lint, typecheck, admin, and web export gates passing; external physical-device APNs/FCM and live VAPID transport transparently marked `BLOCKED` per §4.5/§4.6)
- **Branch:** `upgrade/08-notifications-jobs`
- **Base Commit:** `c102cf2586a06f323c016e76d2fdeddaac969d9a`

---

## 1. Executive Summary

Dateza's notification subsystem has been upgraded from client-computed, ephemeral notifications to a **server-backed, transactional, E2EE-private notification and durable background job architecture**:

1. **Persistent Data Model (`028_notifications_and_durable_jobs.sql`):** Added 6 additive tables (`notifications`, `push_devices`, `notification_preferences`, `notification_outbox`, `notification_delivery_attempts`, `background_job_runs`) with composite pagination indexes, partial unread indexes, deduplication keys, and cascade deletion tied to `profiles(id)` so account deletion cleanly purges all notification history and device registrations.
2. **Transactional Outbox & E2EE Privacy (`backend/notifications/`):** Business transactions (`swipes.js`, `matches.js`, `privatePhotos.js`, `accountSecurity.js`, `admin/accounts.js`, `admin/moderation.js`) enqueue notifications atomically inside the same database transaction. All 8 required notification types (`new_message`, `new_match`, `new_like`, `incoming_call`, `missed_call`, `private_photo_share`, `security_alert`, `moderation_update`) use strictly generic copy and validated internal deep links — decrypted message text, attachment keys, and private photos are never written to `notifications`, `notification_outbox`, or push payloads.
3. **Resilient Delivery Worker (`backend/notifications/outboxWorker.js`, `backend/worker.js`):** Implemented `FOR UPDATE SKIP LOCKED` batch claiming, stale-lock crash recovery, bounded exponential backoff (`5s * 2^(n-1)`, max `30m`), dead-letter transition after `max_attempts`, automatic disabling of `DeviceNotRegistered` tokens, delivery-time block/preference re-checks, traceable per-device `notification_delivery_attempts` rows, and a standalone worker process (`npm --prefix backend run worker`) covering notification delivery, expired media/voice cleanup, expired demo room cleanup, and retention purging.
4. **Multi-Device Mobile & Web Push Client (`mobile/`):** Replaced the client-computed Notification Center (`mobile/app/notifications.tsx`) with a server-backed, cursor-paginated inbox supporting unread counts, mark read, mark all read, filter tabs, loading/error/retry/empty states, and safe internal deep links (`mobile/lib/notificationLinks.ts`). Synced `mobile/app/profile/notifications.tsx` with backend preferences and registered push devices, added Web Push Service Worker (`mobile/public/sw-push.js`) and guarded registration (`mobile/lib/pushRegistration.ts` following Expo SDK 54 docs), and wired push-device cleanup into `signOut()` and `POST /api/auth/logout-all`.

---

## 2. Files Created & Modified in UPG-08

### Database Migration
- `backend/migrations/028_notifications_and_durable_jobs.sql` (new, additive)

### Backend Services, Routes & Standalone Worker
- `backend/notifications/service.js` (new)
- `backend/notifications/pushProviders.js` (new)
- `backend/notifications/outboxWorker.js` (new)
- `backend/notifications/routes.js` (new — mounted at `/api/notifications`)
- `backend/worker.js` (new — standalone durable background worker; `"worker": "node worker.js"` in `backend/package.json`)
- `backend/index.js` (mounted `/api/notifications`)
- `backend/swipes.js` (transactional `new_like` & `new_match` notifications)
- `backend/matches.js` (transactional `new_message` notifications)
- `backend/privatePhotos.js` (transactional `private_photo_share` notifications)
- `backend/accountSecurity.js` (transactional `security_alert` + `disableAllUserDevices` on `logout-all`)
- `backend/admin/accounts.js` & `backend/admin/moderation.js` (transactional `moderation_update` notifications)

### Frontend (Mobile & Web)
- `mobile/public/sw-push.js` (new Web Push Service Worker, exported to `mobile/dist/sw-push.js`)
- `mobile/lib/notificationLinks.ts` (new deep-link validator/resolver)
- `mobile/lib/notificationsApi.ts` (new typed REST client for `/api/notifications/*`)
- `mobile/lib/pushRegistration.ts` (new Web Push + SDK-54-guarded native push registration & logout cleanup)
- `mobile/lib/store.ts` (wired `unregisterCurrentPushDevice()` into `signOut()`)
- `mobile/app/notifications.tsx` (replaced client-generated feed with server-backed paginated Notification Center)
- `mobile/app/profile/notifications.tsx` (synced preferences & registered push device management with backend)

### Tests & Documentation
- `backend/test/notifications.test.js` (new — 4 unit tests)
- `backend/test/notifications.integration.test.js` (new — comprehensive UPG-08 §8 integration suite)
- `backend/test/eligibility.test.js` (added all 8 `/api/notifications/*` routes to route policy inventory)
- `backend/test/integration.test.js` & `backend/scripts/run-integration.js` & `backend/package.json` (wired UPG-08 unit & integration suites)
- `mobile/test/notificationLinks.test.mjs` & `mobile/package.json` (new — 2 mobile unit tests)
- `docs/upgrade/08_NOTIFICATION_DESIGN.md`
- `docs/upgrade/08_OUTBOX_AND_WORKER_DESIGN.md`
- `docs/upgrade/08_TEST_REPORT.md`
- `docs/upgrade/08_COMPLETION_REPORT.md`

---

## 3. Acceptance Gate Checklist

| Acceptance Gate Criterion | Status | Evidence |
| --- | --- | --- |
| Notification records persist | **PASS** | `notifications` table in `028_notifications_and_durable_jobs.sql`; verified in `notifications.integration.test.js` (§2, §3) and server-backed `mobile/app/notifications.tsx`. |
| Delivery attempts are traceable | **PASS** | `notification_delivery_attempts` table records `outbox_id`, `notification_id`, `device_id`, `provider`, `attempt_number`, `status`, `provider_receipt_id`, `error_code`, and `error_message`; verified in `notifications.integration.test.js` (§5, §6). |
| Retry does not produce uncontrolled duplicates | **PASS** | `dedupe_key UNIQUE` prevents duplicate notification creation; `FOR UPDATE SKIP LOCKED` prevents concurrent worker double-claiming; bounded exponential backoff + `max_attempts` -> `dead_letter` + invalid-token auto-disable verified in `notifications.integration.test.js` (§4, §5, §6, §7). |
| Push content does not expose private plaintext | **PASS** | `buildSafeNotificationContent` emits generic copy only; `show_previews` defaults to `FALSE`; `notifications.integration.test.js` (§2) asserts message plaintext (`TOP_SECRET_PRIVATE_MESSAGE_987654`) appears nowhere in `notifications` or `notification_outbox`. |
| Device tests completed or explicitly marked `BLOCKED` | **PASS** | Live iOS/Android Expo Push (APNs/FCM/EAS) and live RFC 8291 VAPID browser push transport are explicitly documented as **BLOCKED** in `08_TEST_REPORT.md` §4 pending owner-provisioned credentials and physical devices. |
| No regressions in existing auth, E2EE, messaging, voice, AI, safety, or admin flows | **PASS** | `test:backend` `125/125`, `test:integration` `119/119`, `test:e2e` `18/18`, `mobile test` `35/35`, `tsc --noEmit` `0` errors, `eslint --max-warnings 0` `0` warnings, `admin build` clean, `build:web` `50` routes clean. |

---

## 4. Remaining Work / Operational Prerequisites (Outside UPG-08 Code Scope)

1. **Native Push Activation (Owner Credentials & Devices Required):** Install `expo-notifications` + `expo-device` in a native EAS dev build, configure APNs/FCM v1 credentials and `EXPO_PROJECT_ID`, enable `EXPO_PUSH_ENABLED=true`, and verify foreground/background notification taps on physical iOS and Android devices.
2. **Web Push Activation (Owner VAPID Provisioning Required):** Generate VAPID keys (`WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`), wire RFC 8291 payload encryption (`web-push` package) in `WebPushProvider`, and verify browser notification permissions and click-through on HTTPS origins.
3. **Production Worker Service:** Provision `npm --prefix backend run worker` as an independent Render Background Worker service (`render.yaml` / Render dashboard) when deployment is authorized.

---

**Phase Stop Notice:** `UPG-08` is complete. Stopping here per Master Specification §5 and awaiting instruction before beginning `UPG-09`.
