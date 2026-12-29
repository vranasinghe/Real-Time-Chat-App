# UPG-05 — Encrypted Voice Messages Design

- **Phase:** `UPG-05 — Encrypted Voice Messages and Transcription`
- **Branch:** `upgrade/05-encrypted-voice`
- **Date:** 2026-12-28
- **Status:** Implemented & Verified (Physical Android/iOS microphone/speaker hardware verification explicitly marked `BLOCKED`)

---

## 1. Platform Recording & Playback Architecture (Expo SDK 54)

Per `AGENTS.md`, we consulted the Expo SDK v54.0.0 documentation before implementation:

- **Web (`Platform.OS === "web"`):**
  - Capability guard `isVoiceRecordingSupported()` ([mobile/lib/voice.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/voice.ts)) checks `navigator.mediaDevices?.getUserMedia` and `typeof MediaRecorder !== "undefined"`. Unsupported browsers keep the microphone button hidden rather than showing a broken control.
  - Codec negotiation selects the first supported container: `audio/webm;codecs=opus` -> `audio/webm` -> `audio/mp4` -> `audio/ogg;codecs=opus`.
  - Live duration timer, pause/resume (when `MediaRecorder.prototype.pause` is available), stop, cancel/discard, automatic stop at `120 s`, RMS waveform sampling via `AudioContext` `AnalyserNode`, and in-memory preview via short-lived `URL.createObjectURL` (revoked on discard/send/unmount).
- **Native Android & iOS (`Platform.OS !== "web"`):**
  - Uses the already-installed `expo-av` (`^16.0.8`) shipped in `mobile/package.json` for `Audio.requestPermissionsAsync()`, `Audio.Recording`, metering, and `Audio.Sound`, recording AAC (`audio/mp4`) and immediately deleting temporary local recording files after reading bytes into memory.
  - Declared native microphone permissions in [mobile/app.json](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app.json): Android `RECORD_AUDIO` and iOS `NSMicrophoneUsageDescription`.
  - **Expo SDK 54 Migration Note:** Expo SDK 54 marks `expo-av` deprecated in favor of `expo-audio`. Using the installed `expo-av` preserves zero lockfile churn while isolating all audio APIs inside [mobile/lib/voice.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/voice.ts) and [mobile/components/VoiceMessagePlayer.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceMessagePlayer.tsx) so migrating to `expo-audio` in a future SDK upgrade is a localized swap.
  - **Temporary File Policy:** Web playback uses in-memory `Blob` URLs revoked on unmount; native playback uses in-memory `data:` URIs passed to `Audio.Sound.createAsync` and unloaded on unmount — avoiding persistent plaintext decrypted audio files on flash storage.

---

## 2. Audio Message & Storage Contract

### 2.1 Database Schema ([025_encrypted_voice_messages.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/025_encrypted_voice_messages.sql))
Strictly additive (passes `dbSafety.test.js` with zero `DROP` statements):
- Dedicated `encrypted_voice_notes` table:
  - `id UUID PRIMARY KEY`, `owner_id`, `match_id`
  - `content_type TEXT NOT NULL DEFAULT 'application/octet-stream' CHECK (content_type = 'application/octet-stream')` — DB-level guarantee that plaintext audio MIME types are never stored.
  - `data BYTEA NOT NULL`
  - `bytes INTEGER CHECK (bytes > 48 AND bytes <= 3145776)` (`3 MB` plaintext max + `48 B` ChaCha20-Poly1305 commitment & auth tag)
  - `duration_ms INTEGER CHECK (duration_ms >= 500 AND duration_ms <= 120000)` (`0.5s` to `120s`)
  - `codec VARCHAR(32) CHECK (codec IN ('audio/webm', 'audio/mp4', 'audio/ogg', 'audio/m4a', 'audio/aac', 'audio/mpeg'))`
  - `expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '7 days')` (configurable via `VOICE_NOTE_RETENTION_HOURS`, `1..720h`, default `168h`).
- Additive columns on `messages`:
  - `voice_note_id UUID REFERENCES encrypted_voice_notes(id) ON DELETE SET NULL`
  - `voice_duration_ms INTEGER CHECK (voice_duration_ms IS NULL OR (voice_duration_ms >= 500 AND voice_duration_ms <= 120000))`
  - `is_voice BOOLEAN NOT NULL DEFAULT FALSE` — preserves `001_indexes_and_constraints.sql`'s `messages_kind_check` (`kind IN ('text','image','location')`) without any destructive `DROP CONSTRAINT` DDL; rows store `kind = 'text', is_voice = TRUE` on disk and API serializers (`backend/matches.js`, `backend/safetyRoutes.js`, `backend/accountLifecycle.js`) project `kind: "voice"` transparently.

### 2.2 REST Endpoints & Authorization (`eligible` Tier)

| Endpoint | Purpose | Enforcement |
| --- | --- | --- |
| `POST /api/voice?matchId=...&durationMs=...&codec=...` | Upload client-encrypted voice ciphertext (`application/octet-stream`) | Rate-limited (`40 / 10 min`), rejects non-octet-stream (`400 encryption_required`), rejects plaintext audio magic bytes (`400 plaintext_audio_rejected`), enforces `500 ms..120 s` duration, `<= 3 MB + 48 B` (`413 voice_too_large`), active match membership & eligible partner (`403`), per-user quota (`429`). |
| `GET /api/voice/:id` | Download encrypted voice ciphertext | Rate-limited (`240 / min`), requires active match membership (`activeMatch`), non-expired `expires_at > NOW()`, returns `404` for outsiders, expired notes, or blocked/unmatched pairs. `Cache-Control: private, no-store, max-age=0`. |
| `POST /api/matches/:matchId/messages` (`kind: "voice"`) | Send E2EE voice message referencing `voice_note_id` | Strictly requires `encrypted: true` (`400 encryption_required`), valid `client_id` UUID (idempotent retries return `200`), verifies `voice_note_id` ownership, `match_id`, and non-expiry (`400 voice_unavailable`). |
| `DELETE /api/matches/:matchId/messages/:messageId` | Delete voice message | Clears `voice_note_id = NULL`, tombstones message, and deletes the owned `encrypted_voice_notes` row. |

### 2.3 Encrypted Message Payload (`kind: "voice"`)
Sealed inside the sender/recipient X25519 + ChaCha20-Poly1305 message envelope:
```json
{
  "id": "123e4567-e89b-42d3-a456-426614174000",
  "key": "<43-char-base64url-per-attachment-key>",
  "codec": "audio/webm",
  "duration_ms": 8400,
  "waveform": [0.18, 0.42, 0.77, "... (24 normalized bars)"]
}
```

---

## 3. UI & Playback Features

- **Composer ([VoiceRecorderBar.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceRecorderBar.tsx)):** Mic button shown only when `FEATURES.voiceMessages && isVoiceRecordingSupported()`. Supports permission request, live recording indicator + duration (`0:00 / 2:00`), live level bar, pause/resume (where supported), stop to preview, play/pause preview, discard, and encrypted send.
- **Bubble Player ([VoiceMessagePlayer.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceMessagePlayer.tsx)):** Play/pause, seekable 24-bar progress waveform, elapsed/total duration, loading spinner, playback error + retry button, expired voice-note state, and opt-in consent-gated **Transcribe** button.
- **Expiration & Account Deletion Cleanup:** Periodic `cleanupExpiredVoiceNotes(io)` in `backend/index.js` purges expired voice blobs and emits `media_expired`; `accountLifecycle.purgeExpiredDeletions()` deletes all `encrypted_voice_notes` owned by purged accounts.
