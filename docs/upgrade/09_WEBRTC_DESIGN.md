# UPG-09 — WebRTC Audio & Video Calling Design

## 1. Technical Feasibility Spike

### 1.1 Inspected Repository Environment
- **Frontend / Mobile:** Expo SDK `~54.0.35`, Expo Router `~6.0.24`, React Native `0.81.5`, React `19.1.0`, `react-native-web ~0.21.0`, Socket.IO client `4.8.3`, Zustand `5.0.14`.
- **Web Targets:** Modern Chromium, Safari, and Firefox browsers with native W3C `RTCPeerConnection`, `navigator.mediaDevices.getUserMedia`, `MediaStream`, and `<audio>` / `<video>` elements.
- **Native Development-Build Requirements (Expo SDK 54 Verified):** Per official Expo SDK v54 documentation (`docs.expo.dev`), `react-native-webrtc` embeds native C++/Java/Objective-C WebRTC libraries and **cannot run inside Expo Go**. Native iOS/Android calling requires installing `expo-dev-client` + `react-native-webrtc`, configuring native camera/microphone permissions and iOS VoIP/CallKit or Android ConnectionService plugins, and compiling custom development binaries (`npx expo run:android` / `eas build --profile development`).
- **Backend:** Node.js + Express + Socket.IO `4.7.5` + PostgreSQL 18. Existing authenticated user-scoped rooms (`user:<id>`), one-time web socket tickets, JWT mobile auth, eligibility checks, block/unmatch enforcement, and UPG-08 transactional notifications (`incoming_call`, `missed_call` already supported in migration `028`).
- **STUN/TURN Infrastructure:** No paid external TURN service is provisioned in this environment. Public STUN is configurable via `WEBRTC_STUN_URLS`, and time-limited RFC 5766 / `coturn` REST ephemeral TURN credentials are generated server-side via `WEBRTC_TURN_URLS` + `WEBRTC_TURN_SHARED_SECRET`.

### 1.2 Architecture Comparison: Option A vs Option B

| Dimension | Option A: Standard WebRTC + Existing Socket.IO Signaling + Ephemeral TURN | Option B: Managed RTC SaaS (LiveKit Cloud / Agora / Daily / Twilio) |
| --- | --- | --- |
| **Compatibility** | Native browser W3C `RTCPeerConnection` on Web (zero extra packages); compatible with `react-native-webrtc` on native once Expo dev builds are provisioned. | Requires adding vendor-specific web & native SDKs (still needs Expo dev builds on native). |
| **Operating Costs** | \$0 for direct P2P / STUN calls; metered relay-only bandwidth for self-hosted `coturn` or Cloudflare TURN (only when symmetric NAT or `call_relay_only` requires relay). | Recurring per-participant-minute SaaS billing for every call, requiring explicit owner approval. |
| **Privacy** | Direct peer-to-peer DTLS-SRTP media encryption; no third-party media server inspects or transcodes streams. Optional `call_relay_only` (`iceTransportPolicy: 'relay'`) prevents peer IP disclosure when TURN is configured. | Media terminates on or passes through vendor cloud SFU infrastructure with vendor-side billing/telemetry logs. |
| **Maintenance** | Low: reuses existing Express auth, PostgreSQL call state machine, Socket.IO `user:<id>` rooms, safety hooks, and UPG-08 notifications. | Medium: requires managing external vendor credentials, room webhooks, token sync, and SDK upgrades. |

### 1.3 Selected Implementation & Platform Gating
- **Selected:** **Option A — Standard WebRTC (`RTCPeerConnection`) with Dateza's existing authenticated Socket.IO signaling and server-generated ephemeral TURN credentials.**
- **Truthful Platform Feature Flag (`mobile/lib/features.ts`):**
  - `isCallingSupported()` returns `true` **only on Web** (`Platform.OS === "web"` with `RTCPeerConnection` available), where real Web-to-Web audio and video media streams are verified end-to-end.
  - On **iOS and Android**, `isCallingSupported()` remains **`false`**: call buttons are hidden in `chat-thread.tsx`, and `/call/audio` & `/call/video` redirect safely to `/(tabs)/chat` until custom Expo Development Builds with `react-native-webrtc` and physical device tests pass.

---

## 2. System Architecture

```
Caller Browser (Web)                 Dateza Backend (Express + Socket.IO + PG)              Callee Browser (Web)
  |                                              |                                                    |
  |-- getUserMedia(audio/video)                  |                                                    |
  |-- POST /api/calls -------------------------->|-- tx: lockPair + auth + prefs + busy check         |
  |                                              |-- INSERT calls (RINGING) + UPG-08 incoming_call    |
  |<-- 201 { call } + call:ringing --------------|-- call:invite (user:<calleeId>) ------------------>|
  |                                              |                                                    |-- IncomingCallOverlay
  |                                              |<-- call:accept (user:<calleeId>, socketId) --------|
  |<-- call:accepted ----------------------------|-- call:answered_elsewhere (other callee sockets) ->|
  |-- GET /api/calls/ice-config ---------------->|   (ephemeral HMAC-SHA1 TURN creds, 300s TTL)       |
  |-- call:offer (SDP) ------------------------->|-- authorize active call -> call:offer ------------>|
  |<-- call:answer (SDP) ------------------------|<-- call:answer (SDP) ------------------------------|
  |<== call:ice-candidate ======================>|<== call:ice-candidate ============================>|
  |                                                                                                   |
  |<====================== Direct / Relayed DTLS-SRTP Encrypted Media Stream ========================>|
  |                                                                                                   |
  |-- call:state (CONNECTED) ------------------->|-- SET connected_at = NOW()                         |
  |-- call:hangup ------------------------------>|-- SET state = ENDED, verified duration_seconds     |
  |<-- call:ended -------------------------------|-- call:ended ------------------------------------->|
```

---

## 3. STUN / TURN & Peer IP Privacy (`backend/calls/iceConfig.js`)

1. **Zero Static Credentials in Frontend Bundles:** `WEBRTC_TURN_SHARED_SECRET` exists solely in backend environment variables and is verified by unit and integration tests to never appear in API responses.
2. **Scoped Short-Lived Credentials (RFC 5766 / `coturn` REST Format):**
   - `username = "<unix_expiry>:<hmac_sha256(secret, userId)[0..15]>"` (pseudonymous user hash avoids logging raw member IDs or emails on TURN servers).
   - `credential = base64(HMAC-SHA1(WEBRTC_TURN_SHARED_SECRET, username))`.
   - Default TTL: `300s` (5 minutes), bounded to `[60s, 3600s]`.
3. **Peer IP Privacy & `call_relay_only` Option:**
   - Standard ICE (`iceTransportPolicy: "all"`) exchanges host and server-reflexive (STUN) candidates, which reveals each peer's public IP address to the other peer during a direct connection.
   - Members can enable `call_relay_only: true` in Privacy & Account Settings (`PATCH /api/account/privacy`). When enabled:
     - `GET /api/calls/ice-config` omits STUN servers and sets `iceTransportPolicy: "relay"` when TURN is configured.
     - If TURN is **not** configured, the server fails closed (`409 relay_required_no_turn` on call initiate/accept; `relayOnlyUnavailable: true` on `ice-config`) rather than silently falling back to direct P2P and leaking the member's IP address.

---

## 4. Calling Privacy & Security Properties

- **Actual Media Security:** WebRTC mandates **DTLS-SRTP** (verified live in Chromium as `TLS_AES_128_GCM_SHA256` key exchange + `SRTP_AES128_CM_HMAC_SHA1_80` media encryption). DTLS certificate fingerprints are authenticated inside the SDP exchanged over Dateza's authenticated TLS/Socket.IO channel.
- **Explicit Distinction from Text E2EE:** Dateza's X25519 + HKDF-SHA256 + ChaCha20-Poly1305 message encryption (`mobile/lib/e2ee/`) protects chat messages, voice notes, and private photos — it does **not** automatically encrypt WebRTC RTP frames. Because SDP fingerprints travel through the Dateza signaling server, a compromised signaling server could theoretically attempt an active SDP MITM unless an out-of-band fingerprint verification or SFrame insertable-streams layer is added in a future upgrade. UI copy states accurately: *"DTLS-SRTP media · Not recorded"*.
- **No Recording / No Biometric Analysis:** Dateza performs zero server-side or client-side automatic call recording and zero facial emotion or attractiveness analysis.
- **Minimal Metadata Persistence (`029_webrtc_calling.sql`):** The `calls` table stores only participant IDs, `match_id`, `call_type`, `state`, `end_reason`, lifecycle timestamps, and server-verified `duration_seconds`. Zero SDP, ICE candidates, or media bytes are persisted.
