# UPG-04 — Advanced Real-Time Messaging Design

- **Phase:** `UPG-04 — Advanced Real-Time Messaging`
- **Branch:** `upgrade/04-advanced-messaging`
- **Date:** 2026-12-28
- **Status:** Implemented & Verified

---

## 1. Architecture & Preserved Foundations

`UPG-04` extends Dateza's existing encrypted 1-on-1 chat stack directly without introducing a parallel messaging architecture:

- **REST-Based Mutations:** All persistent mutations (`POST`, `PATCH`, `DELETE`, `PUT`) go through `/api/matches/:matchId/messages...` ([backend/matches.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/matches.js)) with `authenticateToken` + `eligibility.requireEligible` + locked `findMatch(q, matchId, userId, { lock: true })` transactions.
- **Socket.IO Real-Time Fan-Out:** Confirmed events fan out over existing per-user `user:<id>` rooms (`emitToMatch` / `emitToUsers`), synchronizing all simultaneous devices for both participants automatically.
- **Preserved Invariants:** Existing `client_id` idempotency, forward-only `match_reads` receipts, `?limit` / `?before` pagination, X25519 + HKDF-SHA256 + ChaCha20-Poly1305 E2EE, single-message key reveal for safety reports, ephemeral 12-hour encrypted chat photos, and block/unmatch isolation remain 100% intact.

---

## 2. Additive Schema & Server-Visible Metadata Disclosure

Implemented in [backend/migrations/024_advanced_messaging.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/024_advanced_messaging.sql) (100% additive, zero destructive DDL):

### 2.1 Schema Extensions
- **`messages` columns added:**
  - `reply_to_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL`
  - `edited_at TIMESTAMP WITH TIME ZONE`
  - `edit_version INTEGER NOT NULL DEFAULT 0`
  - `deleted_at TIMESTAMP WITH TIME ZONE`
  - `deleted_by VARCHAR(255)`
  - `pinned_at TIMESTAMP WITH TIME ZONE`
  - `pinned_by VARCHAR(255)`
- **New table `message_reactions`:**
  - `(message_id, user_id)` primary key, `match_id`, `emoji VARCHAR(16)`, `updated_at`
  - Indexes: `idx_message_reactions_match(match_id, message_id)`, `idx_messages_match_pinned(match_id, pinned_at DESC)`, `idx_messages_reply_to(reply_to_message_id)`.

### 2.2 Explicit Metadata Visibility Table (Privacy Transparency)

| Field / Signal | Server-Visible? | Protection & Rationale |
| --- | :---: | --- |
| Message text & reply preview text | **No (E2EE)** | Encrypted end-to-end with X25519 + ChaCha20-Poly1305. Reply previews are decrypted locally on device from the referenced message — never stored in plaintext on server. |
| `reply_to_message_id` | **Yes** | Numeric foreign key strictly validated to belong to the same `match_id` (prevents cross-thread probing). Needed for referential integrity and thread navigation. |
| `edit_version`, `edited_at` | **Yes** | Monotonic version counter required for optimistic concurrency (`409 version_conflict`) and bound into ChaCha20-Poly1305 AAD (`messageEditContext`). |
| `deleted_at`, `deleted_by` | **Yes** | Irreversible deletion tombstone metadata; ciphertext `body` and `media_id` are cleared on delete. |
| `pinned_at`, `pinned_by` | **Yes** | Enforces 1 active pin per conversation across devices. |
| `message_reactions.emoji` | **Yes** | Curated 8-emoji allowlist (`❤️ 😂 👍 🔥 😮 😢 🎉 🙏`) stored per `(message_id, user_id)` for fast atomic aggregation and multi-device sync. |
| `typing:start` / `typing:stop` | **Ephemeral only (never persisted)** | In-memory server throttle/TTL state only; zero DB rows, zero message content. |

---

## 3. Versioned Authenticated Encryption for Edits

Implemented identically in [backend/messageEnvelope.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/messageEnvelope.js) and [mobile/lib/e2ee/core.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/e2ee/core.ts):

- **Original messages (`edit_version = 0`):** Unchanged `["dateza-message", match_id, sender_id, kind, client_id]` (100% compatible with existing `e2ee-vectors.json` and historical messages).
- **Edited messages (`edit_version >= 1`):** Bound to `["dateza-message-edit", match_id, sender_id, kind, client_id, edit_version]` via ChaCha20-Poly1305 AAD.
  - Prevents rollback or replay of prior ciphertexts into a newer `edit_version` (AAD verification fails).
  - `refuseContent()` rejects plaintext downgrade (`400 encryption_required`) and stale keys (`409 key_changed`).
  - `safetyRoutes.js` uses `messageContextFor(message)` so single-message safety reports still verify and open edited messages accurately.

---

## 4. Product Rules: Replies, Reactions, Edits, Deletions & Pins

1. **Replies (`POST /api/matches/:matchId/messages` with `reply_to_message_id`):**
   - Server validates referenced message exists in the **same `match_id`** (`400 invalid_reply_target` otherwise).
   - Client renders a safe decrypted quote preview; tapping jumps to & highlights the referenced message.
   - If the original message was deleted or expired, client gracefully displays `"Original message deleted"` / `"Original message unavailable"` while keeping the reply intact.
2. **Reactions (`PUT`/`DELETE /api/matches/:matchId/messages/:messageId/reaction`):**
   - One reaction per `(message_id, user_id)` from the curated allowlist (`❤️ 😂 👍 🔥 😮 😢 🎉 🙏`).
   - Retry-safe `ON CONFLICT DO UPDATE` upsert; idempotent `DELETE`. Refused on deleted/expired messages (`410`).
3. **Editing (`PATCH /api/matches/:matchId/messages/:messageId`):**
   - Original `sender_id` only (`403 not_sender`).
   - `kind === "text"` only (`400 not_editable`).
   - Non-deleted only (`410 message_deleted`).
   - Allowed within **15 minutes** of creation (`MESSAGE_EDIT_WINDOW_MINUTES`, default `15`; returns `403 edit_window_expired` after).
   - Optimistic concurrency via `expected_version` (`409 version_conflict` on stale edits).
4. **Deletion Tombstones (`DELETE /api/matches/:matchId/messages/:messageId`):**
   - Original `sender_id` only; idempotent on repeat calls.
   - Clears `body = ''`, `encrypted = false`, `media_id = NULL`, `pinned_at = NULL`, `pinned_by = NULL`, removes associated reactions and owned `ephemeral_media` rows, and stamps `deleted_at`/`deleted_by`.
   - Client `mergeMessageSafely()` treats tombstones as **irreversible**: stale pages or out-of-order events can NEVER resurrect a deleted message.
   - **Truthful Scope Notice:** Both UI confirmation modal and docs state explicitly that deletion removes the message from Dateza for both participants, but **cannot remove screenshots or copies already saved outside the app**.
5. **Pinned Messages (`POST`/`DELETE /api/matches/:matchId/messages/:messageId/pin`):**
   - Either active match participant may pin/unpin any non-deleted, non-expired message.
   - Strictly 1 active pin per thread (pinning a new message atomically unpins the prior pin).

---

## 5. Durable Encrypted Offline Outbox & Local Message Search

### 5.1 Encrypted Client Outbox ([mobile/lib/outbox.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/outbox.ts))
- Live messages are sealed with `sealMessage()` **before** entering Zustand state or persisted `AsyncStorage`.
- `enqueueEncryptedOutbox()` throws if `encrypted !== true` — unencrypted message drafts are **never** persisted to storage.
- Tracks `pending`, `sending`, `sent`, `failed`, and explicit retry (`retryMessage` / `"Retry all"`).
- `selectNextDeliverable()` preserves strict **per-thread FIFO order** across retries and reconnect flushes (`flushOutbox` triggers automatically on Socket.IO `connect` and `resumeConnection()`), reusing `client_id` so retries never create duplicates.

### 5.2 Local Decrypted Message Search ([mobile/lib/messageSearch.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/messageSearch.ts), [mobile/app/search.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/search.tsx))
- Zero server-side plaintext indexing: search executes 100% locally in memory against messages the device has downloaded and can legitimately decrypt.
- Skips deleted tombstones, expired media, and undecryptable locked envelopes.
- Clearly states scope in UI (`scope: "downloaded_local_only"`): *"Private on-device search covers only downloaded messages this device can decrypt. Open a conversation and scroll up to load older history."*

### 5.3 Removal of Non-Functional UI (§9)
- Removed the hardcoded mock keyboard overlay (`showSoftInputOnFocus={false}`), dead `Shift`/`123`/`Smile`/`Mic`/`MoreHorizontal`/`"See All"` buttons from [mobile/app/search.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/search.tsx), replacing it with a real native/web keyboard search experience.
- Confirmed the non-functional `"Groups"` filter remains removed from [mobile/app/(tabs)/chat.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/(tabs)/chat.tsx) (no group chat introduced without a separate group encryption spec).
- Confirmed disabled call/voice feature flags (`FEATURES.calls = false`, `FEATURES.voiceMessages = false`) keep pretend buttons hidden.
