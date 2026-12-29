# UPG-04 — Advanced Real-Time Messaging Test Report

- **Phase:** `UPG-04 — Advanced Real-Time Messaging`
- **Branch:** `upgrade/04-advanced-messaging`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0` (CI enforces Node `22` via `.nvmrc`), npm `11.13.0`, PostgreSQL `18.0.2.0` (throwaway isolated local cluster on `127.0.0.1:54329`). Production databases were never touched.

---

## 1. Automated Test & Build Execution Summary

| # | Command | Exit Code | Result | Duration | Exact Counts / Output |
| --- | --- | :---: | :---: | ---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | `2.32s` | **105 / 105** unit tests across 13 suites (includes `messageEditContext` AAD binding, route policy inventory for all 6 new messaging routes, and `dbSafety` verification of `024_advanced_messaging.sql`) |
| 2 | `npm run test:integration` | `0` | **PASS** | `1m 50s` (`92.47s` suite) | **113 / 113** integration tests across 6 suites (all 22 active migrations `001`–`003`, `006`–`024` applied cleanly, including `messaging.integration.test.js`) |
| 3 | `npm run test:e2e` | `0` | **PASS** | `21s` | **18 / 18** E2E checks (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8) |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | `0.66s` | **24 / 24** unit tests across 4 suites (includes 4 new `messaging.test.mjs` suites for outbox, tombstone/version merge, versioned E2EE edit context, and local decrypted search) |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `12s` | `tsc --noEmit` — **0 errors** |
| 6 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS** | `25s` | `expo lint` — **0 errors, 0 warnings** |
| 7 | `eslint . --max-warnings 0` (in `mobile/`) | `0` | **PASS** | `12s` | Full-repo ESLint including `mobile/lib/` and `mobile/test/` — **0 errors, 0 warnings** |
| 8 | `npm --prefix admin run build` | `0` | **PASS** | `0.22s` | `tsc --noEmit && vite build` — **0 errors** (22 modules) |
| 9 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `58s` | **50 static routes** exported cleanly (including upgraded `/chat-thread`, `/chat`, and `/search`) |

---

## 2. UPG-04 §10 Test Coverage Matrix

| # | Required Test Scenario | Test File(s) | Verified Assertions |
| :---: | --- | --- | --- |
| 1 | **Two simultaneous senders** | [messaging.integration.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/messaging.integration.test.js) | Concurrent `Promise.all` `POST /messages` from Alice & Bob both return `201` without lock failure or lost delivery. |
| 2 | **Duplicate events** | `messaging.integration.test.js`, [messaging.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/messaging.test.mjs) | Repeated `POST /messages` with same `client_id` returns original `200` (0 duplicates); duplicate `enqueueEncryptedOutbox` ignored; repeated `PUT`/`DELETE /reaction`, `POST`/`DELETE /pin`, and `DELETE /messages/:id` are idempotent. |
| 3 | **Out-of-order events** | `messaging.test.mjs`, `messaging.integration.test.js` | `mergeMessageSafely` blocks stale `edit_version=1` from overwriting `edit_version=2` and blocks stale copies from resurrecting a deleted tombstone; server rejects stale `expected_version` with `409 version_conflict`. |
| 4 | **Retry after timeout / offline outbox** | `messaging.test.mjs`, `chat.e2e.js` | Encrypted outbox refuses plaintext entries, preserves per-thread FIFO order (`c2` waits while `c1` is `sending`), tracks `pending`/`sending`/`failed`, retries via `includeFailed=true` reusing `client_id`. |
| 5 | **Socket reconnection** | `messaging.integration.test.js` | Bob disconnects while Alice edits & deletes a message; Bob reconnects and fetches thread, observing the deletion tombstone and intact reply reference cleanly. |
| 6 | **Multiple devices for one user** | `messaging.integration.test.js` | Alice holds two simultaneous Socket.IO connections (`aliceDev1`, `aliceDev2`); both receive `new_message` (reply) and `message_reaction` in real time. |
| 7 | **Unauthorized thread access** | `messaging.integration.test.js`, `eligibility.test.js` | Outsider Carol receives `403` on edit, delete, react, and pin; outsider `typing:start` is silently dropped and never reaches participants; non-sender Bob gets `403 not_sender` on edit/delete of Alice's message. |
| 8 | **Blocking during message delivery** | `messaging.integration.test.js` | Blocking ends the match immediately; subsequent `POST /messages` returns `403` and `typing:start` from the blocked member is never relayed. |
| 9 | **Missing referenced message** | `messaging.integration.test.js` | Replying to non-existent message ID `999999` returns `400 invalid_reply_target`; deleting a parent message leaves the child reply intact pointing to the tombstone. |
| 10 | **Deleted and expired media** | `messaging.integration.test.js` | Deleting an encrypted image message clears `media_id` and removes its `ephemeral_media` row (`rowCount === 0`); reacting to or pinning a deleted (`410 message_deleted`) or expired (`410 message_expired`) message is refused. |
| 11 | **Encrypted and legacy message compatibility** | `messaging.integration.test.js`, `messaging.test.mjs`, [messageEnvelope.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/messageEnvelope.test.js), `e2ee.test.mjs` | Both legacy plaintext threads (no keys yet) and E2EE threads work seamlessly; plaintext edit on E2EE thread refused (`400 encryption_required`); versioned `messageEditContext` prevents v0/v1 ciphertext rollback; local search decrypts only readable non-deleted messages. |

---

## 3. Defect Caught & Fixed During Integration Testing

- **Foreign-Key Delete Order on Image Message Deletion (Real Bug Caught):** `DELETE /api/matches/:matchId/messages/:messageId` initially ran `DELETE FROM ephemeral_media` *before* clearing `messages.media_id = NULL`, triggering a PostgreSQL foreign-key violation (`500`) when deleting a photo message. **Fix:** Reordered the transaction in `backend/matches.js` to tombstone `messages` (`media_id = NULL`) first and then delete the owned `ephemeral_media` row. Verified clean `200` and `ephemeral_media` row deletion in `messaging.integration.test.js`.
- **Shared Test DB Pagination Isolation (`recommendations.integration.test.js`):** With 6 integration suites now creating >50 eligible female test accounts in the shared local test DB, `Low Online New` ranked past index 50. Updated the test to walk all pages via cursor pagination (`limit=5`) and assert ordering across the complete ranked sequence.

---

## 4. Platform Verification Boundaries

- **Verified:** Backend Node.js + PostgreSQL 18 + Socket.IO unit, integration, and E2E suites; Mobile unit tests, TypeScript, Expo ESLint, full ESLint, Admin build, and Expo Web static export (`50` routes).
- **BLOCKED (Native Hardware):** Physical Android and iOS runtime UI testing (keyboard handling, haptics, `AsyncStorage` cold-restart outbox flush on real devices) is **BLOCKED** due to lack of physical mobile devices / EAS credentials in this environment.
