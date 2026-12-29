# UPG-08 — Persistent Notification System & E2EE Push Privacy Design

- **Phase:** `UPG-08 — Push Notifications and Durable Background Jobs`
- **Branch:** `upgrade/08-notifications-jobs`
- **Date:** 2026-12-28

---

## 1. Notification Data Model ([028_notifications_and_durable_jobs.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/028_notifications_and_durable_jobs.sql))

Strictly additive schema replacing client-computed notifications with server-authoritative persistence:

| Table | Purpose | Key Constraints & Indexes |
| --- | --- | --- |
| `notifications` | Persistent Notification Center records | Supports all 8 types (`new_message`, `new_match`, `new_like`, `incoming_call`, `missed_call`, `private_photo_share`, `security_alert`, `moderation_update`), `dedupe_key UNIQUE`, `(user_id, created_at DESC, id DESC)`, partial unread index |
| `push_devices` | Multi-device Expo & Web Push registrations | `platform IN ('ios','android','web')`, `provider IN ('expo','web_push')`, `UNIQUE (user_id, provider, push_token)` for idempotent token refresh, `disabled_at` for invalid/logged-out token pruning |
| `notification_preferences` | Per-account category, channel, quiet-mode & preview settings | `show_previews` defaults to `FALSE` (E2EE privacy); `security_alert` & `moderation_update` cannot be silenced in-app |
| `notification_outbox` | Transactional delivery queue | Inserted inside the same DB transaction as the business mutation; `status IN ('pending','processing','delivered','dead_letter','skipped')`, `attempts`, `max_attempts`, `next_attempt_at`, `locked_by`, `locked_at` |
| `notification_delivery_attempts` | Traceable per-device delivery audit log | Records `outbox_id`, `device_id`, `provider`, `attempt_number`, `status` (`sent`, `retryable_error`, `permanent_error`, `invalid_token`, `skipped`), `provider_receipt_id`, `error_code`, `error_message` |
| `background_job_runs` | Durable job execution history | Records `job_name`, `worker_id`, `status`, `processed_count`, `details`, `started_at`, `finished_at` |

---

## 2. E2EE Push Privacy Architecture

Per `UPG-08 §5`, `buildSafeNotificationContent()` in [backend/notifications/service.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/notifications/service.js) guarantees:
- **Zero decrypted message text** in `notifications`, `notification_outbox`, or push provider requests (`"Sent you an encrypted message"` / `"Sent you an encrypted voice message"` / `"Sent you an encrypted photo"`).
- **Zero attachment keys, private photos, or sensitive profile metadata** in any push payload.
- **Validated Internal Deep Links Only:** `sanitizeDeepLink()` (backend) and `parseNotificationDeepLink()` ([mobile/lib/notificationLinks.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/notificationLinks.ts)) restrict navigation strictly to allowlisted Dateza routes (`/chat-thread?matchId=...`, `/(tabs)/likes`, `/profile/privacy-account`, `/notifications`), rejecting external URLs or path traversal.

---

## 3. Platform Strategy (Expo SDK 54 Native vs. Web Push)

Per `AGENTS.md` (Expo SDK v54.0.0 documentation):
- **Native (`ios` / `android`):** `getExpoPushTokenAsync()` is native-only and requires `Platform.OS !== "web"`, `expo-notifications`, EAS project ID, and physical device APNs/FCM credentials. `POST /api/notifications/devices` explicitly rejects `platform: "web"` with `provider: "expo"` (`400`). Live native foreground/background push verification is honestly marked `BLOCKED` pending physical mobile hardware & EAS credentials.
- **Web (`Platform.OS === "web"`):** Uses standard Browser Notification & Web Push APIs (`navigator.serviceWorker` + [mobile/public/sw-push.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/public/sw-push.js) + `PushManager.subscribe` with server-supplied public VAPID key from `GET /api/notifications/push-config`). Unsupported browsers and denied permissions degrade cleanly with clear user messaging.

---

## 4. Server-Backed Notification Center (`mobile/app/notifications.tsx` & `mobile/app/profile/notifications.tsx`)

Replaced the previous client-computed list with `/api/notifications`:
- Unread count badge, single-item mark-read (`POST /api/notifications/:id/read`), mark-all-read (`POST /api/notifications/read-all`), filter tabs, cursor pagination (`Load older notifications`), loading/error/retry states, empty state, and deep-link navigation.
- Settings screen synced with `GET/PATCH /api/notifications/preferences`, displaying registered push devices with individual removal (`DELETE /api/notifications/devices/:id`), and `signOut()` calls `unregisterCurrentPushDevice()` before logout.
