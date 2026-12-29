# UPG-08 — Transactional Outbox & Durable Background Worker Design

- **Phase:** `UPG-08 — Push Notifications and Durable Background Jobs`
- **Core Modules:** [backend/notifications/outboxWorker.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/notifications/outboxWorker.js), [backend/notifications/pushProviders.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/notifications/pushProviders.js), [backend/worker.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/worker.js)
- **Date:** 2026-12-28

---

## 1. Transactional Outbox Pattern

Every business mutation that emits a notification writes BOTH the domain row and the `notifications` + `notification_outbox` rows inside the **same PostgreSQL transaction**:
- `POST /api/matches/:matchId/messages` -> `new_message` (`dedupe_key = msg:<id>`)
- `POST /api/swipes` -> `new_match` (`match:<matchId>:<userId>`) and first `new_like` (`like:<swiper>:<swipee>`)
- `PUT /api/private-photos/matches/:matchId/share` -> `private_photo_share`
- `POST /api/auth/change-password` & `POST /api/auth/logout-all` -> `security_alert` (`logout-all` also disables all active `push_devices`)
- `backend/admin/accounts.js` & `backend/admin/moderation.js` -> `moderation_update`

If a business transaction rolls back, **zero** notification or outbox rows are committed. If it commits, durable delivery is guaranteed even if the HTTP process crashes immediately afterward.

---

## 2. Outbox Delivery Lifecycle, Backoff, Dead-Letter & Crash Recovery

1. **Multi-Worker Atomic Claim (`claimOutboxBatch`):**
   - Uses `FOR UPDATE SKIP LOCKED` on `(status = 'pending' AND next_attempt_at <= NOW()) OR (status = 'processing' AND locked_at < NOW() - stale_interval)`.
   - Re-claims rows left in `'processing'` if a previous worker process crashed mid-flight (`staleLockSeconds = 120`).
2. **Delivery-Time Safety Checks:**
   - Re-checks `user_blocks` (if actor was blocked after enqueue, marks `'skipped'` with `last_error = 'actor_blocked'`).
   - Re-checks `notification_preferences` (honors quiet mode and per-channel opt-in).
   - Fans out across all active (`disabled_at IS NULL`) `push_devices` for the recipient.
3. **Traceable Attempts & Invalid-Token Pruning:**
   - Every provider call writes a `notification_delivery_attempts` row (`sent`, `retryable_error`, `permanent_error`, `invalid_token`, `skipped`).
   - Any `invalid_token` response (e.g., Expo `DeviceNotRegistered` or Web Push `410`) immediately sets `push_devices.disabled_at = NOW()`.
4. **Exponential Backoff & Dead-Letter:**
   - Retryable errors schedule `next_attempt_at = NOW() + min(30m, 5s * 2^(attempts-1))`.
   - When `attempts >= max_attempts` (default `5`), status transitions to `'dead_letter'` with `last_error` preserved for operator inspection.

---

## 3. Standalone Durable Worker Process (`backend/worker.js`)

Dateza no longer relies solely on an in-process timer inside the web server:
- Run independently via `npm --prefix backend run worker` (`node backend/worker.js`), deployable as a dedicated Render Background Worker service alongside the web service.
- Executes and records every cycle in `background_job_runs`:
  1. `notification_outbox` — durable push notification dispatch & retry loop
  2. `expired_media_cleanup` — expired stories, chat images, and encrypted voice notes
  3. `expired_demo_cleanup` — expired live demo rooms
  4. `retention_purge` — reviewed private photos, expired account deletion purges, expired recommendation events, expired risk signals, and closed report evidence past `evidence_expires_at`
