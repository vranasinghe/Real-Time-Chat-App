# UPG-05 — Encrypted Voice Messages & Transcription Test Report

- **Phase:** `UPG-05 — Encrypted Voice Messages and Transcription`
- **Branch:** `upgrade/05-encrypted-voice`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0` (CI enforces Node `22` via `.nvmrc`), npm `11.13.0`, PostgreSQL `18.0.2.0` (throwaway isolated local cluster on `127.0.0.1:54329`). Production databases were never touched.

---

## 1. Automated Test & Build Execution Summary

| # | Command | Exit Code | Result | Duration | Exact Counts / Output |
| --- | --- | :---: | :---: | ---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | `2.48s` | **109 / 109** unit tests across 14 suites (includes 4 new `voiceNotes.test.js` tests, route policy inventory covering `/api/voice` & `/api/voice/transcribe`, and `dbSafety` verification of `025_encrypted_voice_messages.sql`) |
| 2 | `npm run test:integration` | `0` | **PASS** | `2m 06s` (`105.49s` suite) | **115 / 115** integration tests across 7 suites (all 23 active migrations `001`–`003`, `006`–`025` applied cleanly, including 2 comprehensive UPG-05 suites in `voice.integration.test.js`) |
| 3 | `npm run test:e2e` | `0` | **PASS** | `25s` | **18 / 18** E2E checks (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8) |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | `0.89s` | **27 / 27** unit tests across 5 suites (includes 3 new `voice.test.mjs` suites covering `sealVoice`/`openVoice`, AAD domain separation vs photos, metadata validation, and offline outbox retry) |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `17s` (with mobile test) | `tsc --noEmit` — **0 errors** |
| 6 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS** | `33s` | `expo lint` — **0 errors, 0 warnings** |
| 7 | `eslint . --max-warnings 0` (in `mobile/`) | `0` | **PASS** | `53s` | Full-repo ESLint including `mobile/lib/`, `mobile/components/`, and `mobile/test/` — **0 errors, 0 warnings** |
| 8 | `npm --prefix admin run build` | `0` | **PASS** | `0.43s` | `tsc --noEmit && vite build` — **0 errors** |
| 9 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `1m 27s` | **50 static routes** exported cleanly (including updated `/chat-thread` and `/chat` with encrypted voice recorder and playback components) |

---

## 2. UPG-05 §6 Test Coverage Matrix

| # | Required Scenario | Status | Test File(s) / Verification | Verified Assertions / Honest Boundary |
| :---: | --- | :---: | --- | --- |
| 1 | **Microphone denied** | **PARTIAL (Code + Web Build)** / **BLOCKED (Physical Device)** | [mobile/lib/voice.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/voice.ts), [mobile/components/VoiceRecorderBar.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceRecorderBar.tsx) | Explicit `NotAllowedError` / `PermissionDeniedError` (web) and `Audio.requestPermissionsAsync().granted === false` (native) handling surfaces clear permission guidance and releases tracks; live OS microphone prompt on physical Android/iOS hardware is **BLOCKED** (no physical device). |
| 2 | **Recording interrupted** | **PARTIAL (Code + Web Build)** / **BLOCKED (Physical Device)** | [mobile/lib/voice.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/voice.ts), [mobile/components/VoiceRecorderBar.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceRecorderBar.tsx) | Handles `MediaRecorder.onerror`, `track.onended`, component unmount cleanup, automatic stop at `120 s`, and short-recording (`< 500 ms`) discard; real OS call-interruption testing on Android/iOS is **BLOCKED**. |
| 3 | **Invalid upload** | **PASS** | [voiceNotes.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/voiceNotes.test.js), [voice.integration.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/voice.integration.test.js) | Rejects non-`application/octet-stream` (`400`), plaintext WAV/Ogg/FLAC/MP3/WebM/MP4 magic bytes (`400 plaintext_audio_rejected`), unsupported codec (`video/mp4`, `400`), out-of-range duration (`100 ms` / `180 s`, `400`), too-small ciphertext (`30 B <= 48 B`, `400`), and unencrypted `kind: "voice"` message (`400`). |
| 4 | **Oversized recording** | **PASS** | `voice.integration.test.js`, [voice.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/voice.test.mjs) | Upload exceeding `MAX_VOICE_ENCRYPTED_BYTES` (`3 MB + 48 B`) returns `413`; client serialization rejects durations `> 120000 ms`. |
| 5 | **Encrypted attachment corruption** | **PASS** | [mobile/test/voice.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/voice.test.mjs) | Flipping a byte in `sealed` deterministically throws during Poly1305 verification in `openVoice()`. |
| 6 | **Wrong attachment key** | **PASS** | [mobile/test/voice.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/voice.test.mjs) | Opening with a different 256-bit key fails constant-time 32-byte key commitment check; photo/voice cross-domain decryption fails AAD authentication (`"dateza-photo"` vs `"dateza-voice-v1"`). |
| 7 | **Unauthorized download** | **PASS** | `voice.integration.test.js`, [eligibility.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/eligibility.test.js) | Outsider Carol receives `403` on upload and `404` on `GET /api/voice/:id`; route policy inventory verifies all voice & transcription routes enforce `eligible` tier. |
| 8 | **Expired voice note** | **PASS** | `voice.integration.test.js` | Expired `encrypted_voice_notes` returns `404` on download, cannot be attached to a new message (`400`), and is removed by `cleanupExpiredVoiceNotes(io)`. |
| 9 | **Blocked user** | **PASS** | `voice.integration.test.js` | Blocking immediately revokes `GET /api/voice/:id` (`404`) and blocks new uploads (`403`). |
| 10 | **Duplicate send** | **PASS** | `voice.integration.test.js` | Re-sending `POST /api/matches/:matchId/messages` (`kind: "voice"`) with the same `client_id` returns the original message with `200` and creates zero duplicate rows. |
| 11 | **Offline retry** | **PASS** | [mobile/test/voice.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/voice.test.mjs) | Encrypted `kind: "voice"` message queues in `outbox.ts`, transitions `pending -> sending -> failed`, and retries via `selectNextDeliverable(q, true)` preserving `client_id`, `voice_note_id`, and `encrypted: true`. |
| 12 | **Device playback** | **BLOCKED (Physical Device)** / **PASS (Byte-for-Byte E2EE Round Trip + Web Export)** | `voice.integration.test.js`, `npm run build:web` | End-to-end ciphertext upload -> E2EE message delivery -> recipient download -> `openVoice` byte-for-byte audio match verified in integration test; `VoiceMessagePlayer` compiles cleanly in web export (`50` routes) with seek, progress waveform, retry, and expiry UI. Actual speaker playback on physical Android/iOS/browser audio hardware is **BLOCKED** in headless environment. |
| 13 | **Transcription provider timeout** | **PASS** | `voiceNotes.test.js`, `voice.integration.test.js` | Real stalled local HTTP server triggers `AbortController` timeout in `HttpWhisperTranscriptionProvider`, returning `504 transcription_timeout`; endpoint test confirms `504` status and error code. |
| 14 | **Unsupported language behavior** | **PASS** | `voiceNotes.test.js`, `voice.integration.test.js` | Unsupported code (`"de"`) returns `400 unsupported_language`; missing consent returns `400 consent_required`; default unconfigured provider fails closed with `503 transcription_not_configured`; Sinhala (`"si"`) and Tamil (`"ta"`) explicitly report `experimental_unverified_requires_native_review` and `stored: false`. |

---

## 3. Defects Caught & Fixed During Testing

1. **Route Policy Inventory Registration (`eligibility.test.js`):** Mounting `/api/voice` and `/api/voice/transcribe` in `backend/index.js` was caught by the strict router inventory gate in `eligibility.test.js` until both routers were explicitly audited and registered at the `eligible` tier.
2. **PostgreSQL `messages_kind_check` Compatibility (`voice.integration.test.js`):** First integration run surfaced PostgreSQL error `23514` (`new row for relation "messages" violates check constraint "messages_kind_check"`) from `001_indexes_and_constraints.sql` (`kind IN ('text', 'image', 'location')`). Rather than weakening `dbSafety.js` with a destructive `DROP CONSTRAINT` migration, we added a 100% additive `is_voice BOOLEAN NOT NULL DEFAULT FALSE` column in [025_encrypted_voice_messages.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/025_encrypted_voice_messages.sql), stored `kind = 'text', is_voice = TRUE` on disk, and projected `kind: "voice"` in `matches.js`, `safetyRoutes.js`, and `accountLifecycle.js` (also blocking edits of voice messages with `400 not_editable`). Re-running `test:backend` (`109/109`) and `test:integration` (`115/115`) passed cleanly.
3. **Pre-existing TOTP Clock Boundary Note (`admin.integration.test.js:140`):** One intermediate integration run crossed a `:30.000` RFC 6238 TOTP step boundary inside the untouched `admin.integration.test.js` test; re-running `npm run test:integration` confirmed a clean `115/115` exit code `0` pass.

---

## 4. Platform & External Verification Boundaries

- **Verified:** Backend unit (`109/109`), PostgreSQL 18 integration (`115/115`), E2E (`18/18`), Mobile unit (`27/27`), TypeScript (`0` errors), Expo ESLint & full ESLint (`0` errors / `0` warnings), Admin Vite build (`0` errors), Expo Web static export (`50` routes).
- **BLOCKED / UNVERIFIED:**
  - Physical Android and iOS runtime microphone recording, OS interruption handling, and speaker playback (no physical devices or EAS credentials).
  - Live external speech-to-text provider accuracy for English (`en`), Sinhala (`si`), and Tamil (`ta`) (no live Whisper server configured; `DisabledTranscriptionProvider` remains active by default and fails closed with `503`).
