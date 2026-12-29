# UPG-05 — Voice Transcription Architecture & Language Evaluation

- **Phase:** `UPG-05 — Encrypted Voice Messages and Transcription`
- **Implementation:** [backend/transcription.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/transcription.js), [mobile/lib/voice.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/voice.ts), [mobile/components/VoiceMessagePlayer.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/VoiceMessagePlayer.tsx)
- **Production Provider Status:** **`BLOCKED / DISABLED BY DEFAULT`** (`DisabledTranscriptionProvider` fails closed with `503 transcription_not_configured` until an approved local/self-hosted Whisper server or managed provider is configured by the owner).

---

## 1. Privacy & Consent Architecture

Because voice messages are end-to-end encrypted, the server **cannot** transcribe stored voice notes automatically and **never** silently uploads recordings.

1. **User-Initiated Per-Recording Action:** Transcription is strictly opt-in via the `"Transcribe"` button on a single voice message bubble.
2. **Explicit Informed Consent Modal:** Before transmitting anything, the client presents a consent dialog disclosing:
   - Only the **single selected recording** is decrypted on device and sent for temporary speech-to-text processing.
   - Other voice recordings are never uploaded.
   - Neither the audio nor the resulting transcript is stored on Dateza servers.
3. **Server Enforcement (`POST /api/voice/transcribe`):**
   - Rejects any request without `consent_confirmed === true` (`400 consent_required`).
   - Enforces rate limiting (`15 / 10 min`), `<= 3 MB` size limit (`413`), allowed audio codec (`400`), and language allowlist (`400 unsupported_language`).
   - Enforces strict timeout (`TRANSCRIPTION_TIMEOUT_MS`, default `15000 ms`) returning `504 transcription_timeout`.
   - Sets `Cache-Control: no-store`; writes **zero** audio bytes and **zero** transcript text to PostgreSQL, disk, or logs (`stored: false`).
4. **No Persistent Transcript Storage:** Returned transcripts live only in ephemeral React component state for the current screen view and disappear on unmount/navigation. Persistent transcript caching is explicitly deferred until a separately reviewed encrypted transcript storage and deletion policy is approved.

---

## 2. Provider Evaluation (On-Device vs. Local Self-Hosted vs. Managed)

| Option | Privacy Boundary | Feasibility in Current Stack | Recommendation |
| --- | --- | --- | --- |
| **On-Device WASM / Native Whisper (`whisper.cpp` / ONNX)** | Audio never leaves device | High bundle/memory overhead (75–250 MB model weights); requires native dev builds (`expo-dev-client`) and WebGPU/WASM tuning | **Preferred long-term target** for native builds once EAS native dev builds are adopted. |
| **Self-Hosted Local Whisper HTTP (`faster-whisper` / `whisper.cpp` server)** | Audio stays within owner-controlled infrastructure; zero third-party retention | Supported immediately via `HttpWhisperTranscriptionProvider` (`TRANSCRIPTION_PROVIDER=whisper_http`, `TRANSCRIPTION_ENDPOINT=...`) | **Recommended first production option** when owner provisions a Whisper container. |
| **Managed Cloud Speech APIs (OpenAI Whisper / Google Cloud STT)** | Audio leaves Dateza infrastructure to third-party processor | Requires explicit owner approval, API key, DPA, and zero-retention contract | **Deferred / BLOCKED** without owner approval & credentials. |

---

## 3. Language Support & Honest Evaluation Status

| Language | Code | Status in Code (`SUPPORTED_LANGUAGES`) | Accuracy / WER Claim |
| --- | :---: | --- | --- |
| **English** | `en` | `supported_when_provider_configured` | **UNVERIFIED locally** (no live Whisper server running in test environment; standard Whisper `small`/`medium` baseline once deployed). |
| **Sinhala** | `si` | `experimental_unverified_requires_native_review` | **UNVERIFIED — NOT CLAIMED.** UI explicitly labels `"Sinhala (Exp.)"` and warns that accuracy has not been verified by native-speaker review with representative samples. |
| **Tamil** | `ta` | `experimental_unverified_requires_native_review` | **UNVERIFIED — NOT CLAIMED.** UI explicitly labels `"Tamil (Exp.)"` and warns that accuracy has not been verified by native-speaker review with representative samples. |
| **All Other Codes** | e.g. `de`, `fr`, `zz` | Rejected (`400 unsupported_language`) | Fails cleanly with list of allowed codes. |

### Required Native-Speaker Evaluation Protocol (Before Claiming `si` / `ta` Support)
Before removing the `experimental_unverified_requires_native_review` flag for Sinhala or Tamil:
1. Collect a consented, representative evaluation set (`>= 50` short conversational clips per language, including Colombo/regional accents, background noise, and English code-switching).
2. Measure Word Error Rate (WER) and Character Error Rate (CER) on the configured model (e.g., `whisper-large-v3-turbo` vs `whisper-medium`).
3. Conduct native-speaker review for meaning-preserving errors and harmful mistranscriptions.
4. Record exact verified WER/CER figures and obtain owner approval before updating `SUPPORTED_LANGUAGES`.
