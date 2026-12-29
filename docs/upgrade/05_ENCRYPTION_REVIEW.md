# UPG-05 — Encrypted Voice Attachment Security & Cryptography Review

- **Phase:** `UPG-05 — Encrypted Voice Messages and Transcription`
- **Cryptographic Implementation:** [mobile/lib/e2ee/core.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/e2ee/core.ts), [mobile/lib/e2ee/index.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/e2ee/index.ts)
- **Server Enforcement:** [backend/voiceNotes.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/voiceNotes.js), [backend/matches.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/matches.js)

---

## 1. Cryptographic Construction (Consistent with Reviewed Photo Encryption)

No custom cryptographic primitives or protocols were invented. Voice attachment encryption reuses Dateza's existing reviewed `@noble` `HKDF-SHA256` + `ChaCha20-Poly1305` construction (`sealWithKey` / `openWithKey`) with strict **AAD domain separation**:

1. **Per-Attachment Key Generation:** Sender generates a fresh 256-bit random key `K_voice` via CSPRNG (`Crypto.getRandomValues(32)`).
2. **Key Expansion (`expand(K_voice)`):**
   - `HKDF-SHA256(ikm = K_voice, salt = "", info = "dateza-e2ee-v1 seal", len = 76)`
   - `cipherKey = bytes[0..32)` (256-bit ChaCha20 key)
   - `nonce = bytes[32..44)` (96-bit nonce — safe because `K_voice` is single-use)
   - `commitment = bytes[44..76)` (256-bit key commitment preventing multi-key / invisible-salamander attacks)
3. **Authenticated Encryption:**
   - `ciphertext || tag = ChaCha20-Poly1305(cipherKey, nonce, AAD = "dateza-voice-v1").encrypt(audioBytes)`
   - Stored blob format: `commitment (32B) || ciphertext (N B) || authTag (16B)` (exact `+48 B` overhead).
4. **Domain Separation vs. Photos:**
   - Photos use `AAD = "dateza-photo"`.
   - Voice notes use `AAD = "dateza-voice-v1"`.
   - Cross-opening a photo ciphertext with `openVoice` or a voice ciphertext with `openPhoto` deterministically fails Poly1305 authentication (verified in `mobile/test/voice.test.mjs`).
5. **Key Delivery:**
   - `K_voice` is placed inside the JSON payload sealed by `sealMessage()` (X25519 + HKDF-SHA256 + ChaCha20-Poly1305 bound to `["dateza-message", match_id, sender_id, "voice", client_id]`).
   - The backend **never** receives `K_voice` during upload or retrieval.

---

## 2. Defense-in-Depth Against Plaintext Leakage

| Threat | Mitigation | Verified By |
| --- | --- | --- |
| Client accidentally uploads unencrypted audio | `POST /api/voice` requires `Content-Type: application/octet-stream` AND rejects known audio magic bytes (`RIFF/WAVE`, `OggS`, `fLaC`, `ID3`/MPEG, EBML/WebM, `ftyp`/MP4/M4A) with `400 plaintext_audio_rejected`. DB CHECK enforces `content_type = 'application/octet-stream'` and `bytes > 48`. | `voiceNotes.test.js`, `voice.integration.test.js` |
| Plaintext `kind: "voice"` message downgrade | `POST /api/matches/:matchId/messages` unconditionally rejects `kind === "voice" && !encrypted` (`400 encryption_required`), even in legacy threads without keys. | `voice.integration.test.js` |
| Tampered ciphertext on server/transit | Poly1305 auth tag verification fails on any single-bit flip in `openVoice()`. | `mobile/test/voice.test.mjs` |
| Wrong attachment key | Constant-time 32-byte key-commitment check (`sameBytes`) rejects wrong keys before decryption. | `mobile/test/voice.test.mjs` |
| Unauthorized outsider download | `GET /api/voice/:id` checks active match membership (`activeMatch`) and non-expiry, returning `404` to non-participants. | `voice.integration.test.js` |
| Access after block or unmatch | Blocking ends the match immediately; `GET /api/voice/:id` returns `404` and `POST /api/voice` returns `403`. | `voice.integration.test.js` |
| Persistent decrypted audio on device | Web uses in-memory `Blob` URLs revoked on unmount; native uses in-memory `data:` URIs and deletes temporary recorded files right after reading into memory. | Code inspection (`voice.ts`, `VoiceMessagePlayer.tsx`) |

---

## 3. Server-Visible Metadata & Residual Limitations

- **Server-Visible Metadata:** `encrypted_voice_notes` stores `owner_id`, `match_id`, `bytes`, `duration_ms`, `codec`, `created_at`, and `expires_at` (required for quota enforcement, expiry cleanup, and client player validation). Actual speech audio is never visible to the server.
- **Forward Secrecy Inherited Limitation:** As documented in `UPG-01`, the outer message envelope uses static X25519 identity keys; compromise of a member's private key compromises past message envelopes carrying attachment keys (though expired `encrypted_voice_notes` blobs are hard-deleted from Postgres after retention expires).
- **Independent Cryptographic Review Gate:** Remains required prior to broad production launch.
