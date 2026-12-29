# UPG-09 — WebRTC Calling Platform Test Matrix & Verification Report

- **Branch:** `upgrade/09-webrtc-calling`
- **Runtime:** Node.js `v24.16.0` on Windows, isolated throwaway PostgreSQL 18 clusters (no production DB touched), headless Chromium via Playwright for live Web-to-Web WebRTC verification.

---

## 1. Automated Suite Verification Results

| Command | Scope | Result | Counts | Duration | Exit Code |
| --- | --- | --- | --- | --- | --- |
| `npm run test:backend` | All 18 backend unit suites (including `test/calls.test.js`, `dbSafety`, `eligibility` route policy) | **PASS** | **128 / 128** | `2.43s` | `0` |
| `npm run test:integration` | All 11 integration suites (including `test/calls.integration.test.js`) + 27 active migrations (`001`–`003`, `006`–`029`) | **PASS** | **121 / 121** | `2m56s` (`143.77s` tests) | `0` |
| `npm run test:e2e` | Chat + Images E2E regression suite | **PASS** | **18 / 18** (`10` chat + `8` images) | `45s` | `0` |
| `node backend/scripts/run-webrtc-browser-test.js` | Live 2-peer Chromium Web-to-Web audio + video DTLS-SRTP media + mid-call block termination | **PASS** | **2 live calls + block termination** | `42s` | `0` |
| `npm --prefix mobile test` | All 9 mobile unit suites (including `test/calls.test.mjs`) | **PASS** | **38 / 38** | `1.07s` | `0` |
| `npm --prefix mobile run typecheck` | TypeScript strict typecheck (`tsc --noEmit`) | **PASS** | `0` errors | `18s` (with mobile test) | `0` |
| `.\node_modules\.bin\eslint.cmd . --max-warnings 0` (in `mobile/`) | Full ESLint check across mobile workspace | **PASS** | `0` errors, `0` warnings | `31s` | `0` |
| `npm --prefix admin run build` | Admin Vite + TypeScript production build | **PASS** | `0` errors | `327ms` | `0` |
| `npm run build:web` | Expo SDK 54 static web export (`dist/`, including `/call/audio` & `/call/video`) | **PASS** | `50` static routes | `1m12s` | `0` |

---

## 2. Live Web-to-Web WebRTC Media Evidence (`run-webrtc-browser-test.js`)

Two independent Chromium browser contexts (Alice and Bob) with synthetic microphone/camera streams (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`) connected to the real Dateza backend (`POST /api/calls`, `GET /api/calls/ice-config`, Socket.IO signaling):

| Call | Cipher Suite (`getStats()`) | Alice Inbound Media | Bob Inbound Media | Outcome |
| --- | --- | --- | --- | --- |
| **Audio-Only** (`4045ff26-d736-49fa-81ae-f6bd10c282dd`) | DTLS `TLS_AES_128_GCM_SHA256`, SRTP `SRTP_AES128_CM_HMAC_SHA1_80` | `3,806` audio bytes (`79` RTP packets), `remoteTracks: ["audio"]` | `4,287` audio bytes (`79` RTP packets), `remoteTracks: ["audio"]` | `ENDED`, server-verified `duration_seconds: 2` |
| **Video + Audio** (`073dca40-7f3f-498f-b3d5-4ed7ad459739`) | DTLS `TLS_AES_128_GCM_SHA256`, SRTP `SRTP_AES128_CM_HMAC_SHA1_80` | `4,597` audio bytes (`94` pkts) + `96,454` video bytes (`36` frames decoded) | `4,617` audio bytes (`94` pkts) + `102,197` video bytes (`36` frames decoded) | Terminated immediately on mid-call `POST /api/safety/blocks` (`reason: "blocked"`) |

---

## 3. UPG-09 §10 Testing Matrix (Honest Verification Status)

| # | Scenario | Status | Evidence / Blocker Detail |
| --- | --- | --- | --- |
| 1 | **Web to Web (Audio & Video)** | **PASS** | Live Chromium 2-peer test verified DTLS-SRTP connection, bidirectional audio RTP bytes/packets, bidirectional video decoded frames, and verified duration (`backend/scripts/run-webrtc-browser-test.js`). |
| 2 | **Android to Web** | **BLOCKED** | Requires Expo custom Development Build (`expo-dev-client` + `react-native-webrtc`) and physical Android device; native feature flag intentionally stays `false` (`isCallingSupported()`). |
| 3 | **Android to Android** | **BLOCKED** | Requires two Android devices / custom Expo Development Builds with `react-native-webrtc`; native feature flag stays `false`. |
| 4 | **iOS to supported clients** | **BLOCKED** | Requires macOS/Xcode or EAS iOS Development Build (`react-native-webrtc` + CallKit/VoIP entitlements) and physical iOS device; native feature flag stays `false`. |
| 5 | **TURN relay** | **BLOCKED (Live Relay) / PASS (Credential & Policy Logic)** | Ephemeral HMAC-SHA1 credential generation, secret non-disclosure, and `relay`-only fail-closed policy verified in `calls.test.js` & `calls.integration.test.js`. Live relayed media transport requires an owner-provisioned hosted TURN server (`coturn` / Cloudflare TURN). |
| 6 | **Weak network** | **BLOCKED (Live RF/Throttle)** | `reconnecting` / `failed` peer-state handlers implemented in `mobile/lib/webrtc.ts` & `mobile/lib/callStore.ts`; real packet-loss/jitter field verification requires physical network throttling harness. |
| 7 | **Network change (Wi-Fi <-> Cellular)** | **BLOCKED (Device/Network)** | `AppState` foreground socket reconnect + `syncActiveCallFromServer()` implemented; live Wi-Fi/cellular ICE restart requires physical mobile hardware + TURN. |
| 8 | **Permission denied** | **PASS (Unit & UI Handling)** | `classifyMediaError(NotAllowedError)` tested in `mobile/test/calls.test.mjs`; call UI surfaces clear permission denial notice and tears down cleanly without ringing peer. |
| 9 | **Camera unavailable** | **PASS (Unit & Fallback Logic)** | `classifyMediaError(NotFoundError)` + automatic audio-only fallback with user warning implemented in `mobile/lib/webrtc.ts` and tested in `mobile/test/calls.test.mjs`. |
| 10 | **Concurrent invitations** | **PASS** | `lockPair` + `idx_calls_active_match` + `409 call_busy` verified in `backend/test/calls.integration.test.js`. |
| 11 | **Call timeout (`MISSED`)** | **PASS** | Ring timeout transitions `RINGING -> MISSED` (`duration_seconds = null`), emits `call:missed`, and persists UPG-08 `missed_call` notification (`calls.integration.test.js`). |
| 12 | **Block during active call** | **PASS** | Verified in BOTH `backend/test/calls.integration.test.js` and live Chromium `run-webrtc-browser-test.js`: mid-call `POST /api/safety/blocks` immediately transitions call to `ENDED` and delivers `call:ended` (`reason: "blocked"`). Also verified `logout-all` (`session_revoked`) termination. |
| 13 | **App background & foreground transitions** | **PARTIAL / BLOCKED (Native Background)** | Foreground `AppState` reconnect + `/api/calls/active` resync implemented in `mobile/lib/store.ts` & `mobile/lib/callStore.ts`. Native OS background ringing (iOS PushKit / Android Foreground Service) requires native dev builds and remains explicitly disabled. |
