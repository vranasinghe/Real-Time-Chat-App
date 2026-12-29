# UPG-12 — Consolidated Known Limitations (`12_KNOWN_LIMITATIONS.md`)

This document consolidates every verified technical, cryptographic, platform, AI/ML, and operational limitation of Dateza as of `UPG-12`. No limitation is hidden or minimized.

---

## 1. Security & Cryptographic Limitations

1. **No Independent Third-Party Security Review:** All security and E2EE testing to date has been automated internal unit/integration verification. An external specialist audit is mandatory before making production cryptographic claims.
2. **Static Per-Device X25519 Keys (No Double Ratchet Forward Secrecy):** Dateza encrypts messages with `X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305` (with AAD binding). Compromise of a user's long-term private key or recovery secret could expose previously captured ciphertexts for that key generation. Forward secrecy and post-compromise security would require adopting a reviewed protocol (e.g., Signal Double Ratchet) in a future major release.
3. **Server-Visible Metadata:** Routing metadata (sender ID, recipient ID, match ID, message timestamps, message IDs, deletion tombstones, pin state, and reaction emoji selections) remains visible to the backend for authorization, ordering, and delivery.
4. **WebRTC Security Boundary:** Audio and video calls use standard WebRTC **DTLS-SRTP** peer encryption, which is distinct from the text-message E2EE protocol. Direct P2P ICE candidates can reveal peer IP addresses unless the user enables `call_relay_only` **and** a TURN server is configured.
5. **Self-Declared Adult Eligibility:** Age gating validates declared date of birth (`18+`) and supports an extensible verification-status model, but does **not** perform government ID or third-party age-assurance verification yet.
6. **Single-Instance Rate Limit Store:** `express-rate-limit` currently uses an in-memory store per Node.js process. Multi-instance public deployments should back rate limiting with Redis or an edge WAF.

---

## 2. Platform, Browser & Hardware Limitations

1. **Physical Android & iOS Untested (`BLOCKED`):** Native code compiles cleanly under TypeScript and ESLint, and Expo Web builds 50 static routes, but no physical Android device, Android emulator, physical iOS device, or iOS simulator was available in the local Windows environment. Native-only features (SecureStore runtime, native mic recording, native WebRTC, native push notifications) are unverified on real hardware.
2. **Browser Coverage (`Chrome/Chromium` Only):** Live UI responsive tests (`375×812`, `768×1024`, `1440×900`) and live 2-peer WebRTC media tests ran on local Chrome/Chromium. **Firefox** and **Safari** (macOS/iOS) remain **BLOCKED/untested**.
3. **WebRTC Feature Flag Scope:** `isCallingSupported()` intentionally enables calling on **Web only** until native WebRTC development builds and external TURN relays are verified.
4. **Video Stories Disabled:** Insecure/unmoderated video story uploads remain intentionally disabled in `mobile/lib/features.ts` until a dedicated video transcoding and moderation pipeline is built.
5. **No Group Chat:** Group conversations and fake Groups UI tabs were removed in `UPG-04`. Group chat requires a dedicated group membership and group encryption (e.g., MLS) design.

---

## 3. AI, ML & Localization Limitations

1. **Synthetic Recommendation Evaluation Only:** Offline evaluation (`content-v1` NDCG@5 = `0.966`, `0` safety violations) proves deterministic ranking and constraint logic on reproducible synthetic scenarios. **Real-world user preference accuracy is `UNVERIFIED`** because no real production interaction history exists. Collaborative filtering and learned rankers are intentionally inactive.
2. **Rule-Based AI Baseline Default:** Conversation starters, smart reply rewrites, translation helpers, and profile writing assistance default to `RuleBasedAiProvider` (`rule-based-v1`) so zero paid API calls occur without owner approval. External LLM provider integration is implemented via `OpenAiCompatibleProvider` but has not been live-tested against a paid API key.
3. **Sinhala (`si`) and Tamil (`ta`) Experimental Status:** Translation, transcription, and multilingual scam rules for Sinhala and Tamil are explicitly labeled `experimental_unverified_requires_native_review` until native-speaker evaluation datasets are reviewed.
4. **Voice Transcription Disabled by Default:** `/api/voice/transcribe` fails closed (`503 transcription_not_configured`) unless an approved local/self-hosted Whisper HTTP bridge (`TRANSCRIPTION_PROVIDER=whisper_http`) is explicitly provisioned.
5. **Supervised Safety ML Deferred:** The safety pipeline relies on explainable rules and heuristics (`15/15` scam + `6/6` risk engine scenarios passing). Supervised ML fraud/abuse models are intentionally deferred (`DEFERRED_BLOCKED`) until authorized labeled moderation data exists.

---

## 4. Infrastructure & Dependency Limitations

1. **External Services Unprovisioned Locally:** Live Expo Push (FCM/APNs), RFC 8291 Web Push (VAPID sender package), external coturn/TURN relay, external S3/R2 bucket, managed Redis cluster, and Resend email delivery are unprovisioned in the local test environment and require staging credentials for live end-to-end confirmation.
2. **Verified Load Bottleneck:** Staged local load tests (`50`–`500` clients, `0` HTTP errors, peak `568.0 req/s`) showed PostgreSQL connection pool queuing peaking at `827` waiters under `PG_POOL_MAX=20` at 500 concurrent clients (`P95 = 735 ms`). Higher public concurrency requires PgBouncer / connection pooling and horizontal API scaling with Redis.
3. **Mobile Transitive npm Advisories:** `backend` (`0`) and `admin` (`0`) have zero npm vulnerabilities, and `mobile` has **0 critical** vulnerabilities, but `mobile` carries `8` high and `11` moderate advisories in transitive Expo SDK 54 / React Native dependencies that require a coordinated Expo SDK upgrade rather than forced breaking overrides.
