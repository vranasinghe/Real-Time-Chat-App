# UPG-04 — Messaging REST & Socket.IO Event Contract

- **Phase:** `UPG-04 — Advanced Real-Time Messaging`
- **Server Implementation:** [backend/matches.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/matches.js), [backend/index.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/index.js)
- **Client Implementation:** [mobile/lib/store.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/store.ts), [mobile/app/chat-thread.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/chat-thread.tsx)
- **Authorization Tier:** Every REST route is `eligible` (`authenticateToken` + `eligibility.requireEligible`); every Socket.IO connection requires valid session/ticket + active eligibility.

---

## 1. REST Endpoints (`/api/matches`)

| Method & Path | Purpose | Key Request Fields | Success | Notable Error Codes |
| --- | --- | --- | :---: | --- |
| `GET /:matchId/messages` | Paginated thread history (`?limit`, `?before`) including `reactions[]`, `reply_to_message_id`, `edited_at`, `edit_version`, `deleted_at`, `pinned_at` | Query `limit` (`1..100`), `before` (int) | `200` | `400`, `403` |
| `POST /:matchId/messages` | Create message (idempotent via `client_id`) with optional in-thread reply target | `body`, `kind`, `client_id` (UUID), `encrypted`, `media_id?`, `reply_to_message_id?` | `201` (new) / `200` (retry) | `400 invalid_reply_target`, `400 encryption_required`, `403`, `409 key_changed` |
| `PATCH /:matchId/messages/:messageId` | Edit own text message within 15 min window using versioned E2EE context | `body`, `encrypted`, `expected_version?` | `200` | `400 not_editable`, `400 encryption_required`, `403 not_sender`, `403 edit_window_expired`, `409 version_conflict`, `410 message_deleted` |
| `DELETE /:matchId/messages/:messageId` | Irreversible deletion tombstone (sender-only, idempotent; removes reactions & owned media) | — | `200` | `403 not_sender`, `404` |
| `PUT /:matchId/messages/:messageId/reaction` | Add or change caller's emoji reaction (idempotent upsert) | `emoji` (`❤️ 😂 👍 🔥 😮 😢 🎉 🙏`) | `200` | `400 invalid_reaction`, `403`, `404`, `410 message_deleted`, `410 message_expired` |
| `DELETE /:matchId/messages/:messageId/reaction` | Remove caller's emoji reaction (idempotent) | — | `200` | `403`, `404` |
| `POST /:matchId/messages/:messageId/pin` | Pin message (1 active pin per thread) | — | `200` | `403`, `404`, `410 message_deleted`, `410 message_expired` |
| `DELETE /:matchId/messages/:messageId/pin` | Unpin message (idempotent) | — | `200` | `403`, `404` |
| `POST /:matchId/read` | Advance monotonic read receipt pointer | `last_read_message_id` | `200` | `400`, `403` |

---

## 2. Socket.IO Event Contract (Per-User Rooms `user:<id>`)

All server-to-client events are delivered to every active socket of the authorized recipient(s) via `emitToMatch` / `emitToUsers`, ensuring multi-device consistency.

### 2.1 Server -> Client Events

| Event Name | Trigger | Payload Shape | Persistence |
| --- | --- | --- | :---: |
| `new_message` | `POST /:matchId/messages` (`201`) | Full `Message` row (incl. `reply_to_message_id`, `reactions: []`, `edit_version: 0`) | Persisted in `messages` |
| `message_updated` | `PATCH /:matchId/messages/:messageId` | Full updated `Message` row (`body`, `encrypted`, `edit_version`, `edited_at`, `reactions`) | Persisted in `messages` |
| `message_deleted` | `DELETE /:matchId/messages/:messageId` | `{ match_id, message_id, deleted_at, deleted_by }` | Tombstone in `messages` |
| `message_reaction` | `PUT` / `DELETE .../reaction` | `{ match_id, message_id, user_id, emoji: string \| null, action: "set" \| "removed", updated_at? }` | Persisted in `message_reactions` |
| `message_pinned` | `POST` / `DELETE .../pin` | `{ match_id, message_id, pinned_at: string \| null, pinned_by: string \| null }` | Persisted in `messages` |
| `messages_read` | `POST /:matchId/read` | `{ match_id, user_id, last_read_message_id }` (respects `privacy_settings.read_receipts`) | Persisted in `match_reads` |
| `typing:start` | Authorized partner `typing:start` | `{ match_id, user_id, expires_in_ms }` (sent ONLY to other participant) | **Ephemeral (never persisted)** |
| `typing:stop` | Partner `typing:stop`, auto-expiry (`5s`), or last socket disconnect | `{ match_id, user_id }` | **Ephemeral (never persisted)** |
| `connection_removed` | Block or unmatch | `{ match_id }` (clients immediately drop thread, outbox, and typing state) | — |

### 2.2 Client -> Server Events (Ephemeral Typing)

| Event Name | Payload | Server Authorization & Safeguards |
| --- | --- | --- |
| `typing:start` | `{ match_id: string }` | Validates `match_id` (`<=255` chars), re-checks `session.loadSession()` + `eligibility.evaluate(account).eligible` + `findMatch()` (active match, not blocked/unmatched). Throttled per `(userId, matchId)` (`TYPING_THROTTLE_MS`, default `800 ms`). Auto-expires after `TYPING_TTL_MS` (default `5000 ms`) emitting `typing:stop`. Extra payload fields are ignored and never logged or stored. |
| `typing:stop` | `{ match_id: string }` | Clears server auto-expiry timer and relays `typing:stop` to the other active match participant. |
