# UPG-09 — WebRTC Audio & Video Calling: Completion Report

- **Phase:** `UPG-09` (WebRTC Audio and Video Calling)
- **Overall Status:** **PARTIAL** — Backend call state machine, authenticated Socket.IO signaling, ephemeral TURN credential generator, safety/session termination hooks, calling privacy settings, WebRTC client + real audio/video screens, and **live Chromium Web-to-Web audio & video DTLS-SRTP media** are **PASS**. External **live TURN relay transport** and **native iOS/Android physical-device / Expo Development Build** test matrix items are explicitly marked **BLOCKED** pending external infrastructure and devices, and calling remains cleanly disabled on native (`isCallingSupported() === false` on iOS/Android).
- **Branch:** `upgrade/09-webrtc-calling`

---

## 1. Executive Summary

Replaced Dateza's disabled placeholder call screens (which previously displayed hardcoded Unsplash images of "Elena") with a real, server-authorized WebRTC 1:1 audio and video calling system on Web while maintaining strict truthfulness and platform gating on unverified native targets:

1. **Minimal Call Metadata Schema (`029_webrtc_calling.sql`):** Stores call lifecycle metadata, enforced 10-state `CHECK` constraint, and `idx_calls_active_match` partial unique index. Stores zero SDP, ICE candidates, or call media.
2. **Server-Authorized 10-State Machine (`backend/calls/stateMachine.js`, `service.js`):** Enforces `CREATED -> RINGING -> ACCEPTED -> CONNECTING -> CONNECTED -> ENDED` (plus `DECLINED`, `CANCELLED`, `MISSED`, `FAILED`), role-based transition checks, concurrency locking (`lockPair` + `FOR UPDATE`), server-computed verified duration, ring timeout (`MISSED`), and UPG-08 `incoming_call` / `missed_call` notifications.
3. **Authenticated, Rate-Limited Signaling (`backend/calls/signaling.js`, `routes.js`):** All 8 `/api/calls/*` REST routes and 9 `call:*` Socket.IO events enforce live session/eligibility validation, active match & non-blocked checks, per-user rate limits, SDP/ICE size and shape validation, user-scoped `user:<id>` rooms only, and multi-device `call:answered_elsewhere` dismissal.
4. **Ephemeral TURN Credentials & Calling Privacy (`backend/calls/iceConfig.js`, `backend/accountLifecycle.js`):** Generates scoped short-lived HMAC-SHA1 TURN credentials without exposing permanent secrets; adds `allow_calls` and `call_relay_only` privacy settings (failing closed with `409 relay_required_no_turn` if a member enables relay-only IP privacy when TURN is unconfigured).
5. **Safety & Session Termination Hooks:** Mid-call blocking, unmatching, admin suspension/ban, `logout-all`, password change/reset, account deactivation, and deletion requests immediately terminate active calls and notify peers.
6. **Real WebRTC Client & Call UI (`mobile/`):** Implemented `WebRtcSession`, `useCallStore`, global `<IncomingCallOverlay />`, real `/call/audio` & `/call/video` screens with live `<audio>`/`<video>` rendering, mute, camera toggle, camera switch (when >=2 cameras), remote audio toggle, DTLS-SRTP disclosure badge, and chat-thread call buttons enabled **only** when `isCallingSupported()` is true (Web).

---

## 2. Files Created & Modified in UPG-09

### Backend
- `backend/migrations/029_webrtc_calling.sql` (new)
- `backend/calls/stateMachine.js` (new)
- `backend/calls/iceConfig.js` (new)
- `backend/calls/service.js` (new)
- `backend/calls/signaling.js` (new)
- `backend/calls/routes.js` (new)
- `backend/index.js` (mounted `/api/calls`, registered `registerCallSignaling`)
- `backend/accountLifecycle.js` (added `allow_calls` & `call_relay_only` privacy settings + call termination on deactivate/delete-request)
- `backend/safetyRoutes.js` (call termination on block & unmatch)
- `backend/admin/accounts.js` (call termination on suspend & ban)
- `backend/accountSecurity.js` (call termination on `logout-all`, password change, password reset)
- `backend/worker.js` (added `cleanupStaleCalls` to durable maintenance sweep)
- `backend/test/calls.test.js`, `backend/test/calls.integration.test.js`, `backend/test/eligibility.test.js`, `backend/test/integration.test.js`, `backend/package.json`, `backend/scripts/run-integration.js`
- `backend/scripts/verify-webrtc-web.py`, `backend/scripts/run-webrtc-browser-test.js` (reproducible live Chromium WebRTC verification harness)

### Mobile / Web Client
- `mobile/lib/features.ts` (added `isCallingSupported()` gating calling strictly to Web)
- `mobile/lib/callsApi.ts` (new)
- `mobile/lib/webrtc.ts` (new)
- `mobile/lib/callStore.ts` (new)
- `mobile/components/IncomingCallOverlay.tsx` (new)
- `mobile/app/call/audio.tsx` & `mobile/app/call/video.tsx` (replaced hardcoded Unsplash placeholders with real WebRTC screens)
- `mobile/app/_layout.tsx` (mounted `<IncomingCallOverlay />`)
- `mobile/app/chat-thread.tsx` (wired audio/video call buttons behind `isCallingSupported()`)
- `mobile/app/profile/privacy-account.tsx` & `mobile/lib/types.ts` (added `allow_calls` & `call_relay_only` controls)
- `mobile/lib/store.ts` (bound call socket lifecycle, teardown on sign-out/reset, foreground active-call sync)
- `mobile/test/calls.test.mjs` & `mobile/package.json`

### Deliverables
- `docs/upgrade/09_WEBRTC_DESIGN.md`
- `docs/upgrade/09_CALL_STATE_MACHINE.md`
- `docs/upgrade/09_SIGNALING_CONTRACT.md`
- `docs/upgrade/09_PLATFORM_TEST_MATRIX.md`
- `docs/upgrade/09_COMPLETION_REPORT.md`

---

## 3. Acceptance Gate Summary

| Acceptance Gate Criterion | Status | Notes |
| --- | --- | --- |
| Real audio communication verified | **PASS** | Live Chromium 2-peer DTLS-SRTP audio verified (`3,806` / `4,287` inbound RTP bytes, `79` packets each, `duration_seconds: 2`). |
| Real video communication verified | **PASS** | Live Chromium 2-peer DTLS-SRTP video+audio verified (`96,454` / `102,197` video bytes, `36` frames decoded each). |
| Authorization and signaling tests pass | **PASS** | `128/128` backend unit, `121/121` integration, `18/18` E2E, `38/38` mobile unit, live mid-call block termination verified. |
| TURN connectivity verified | **BLOCKED (External Infrastructure)** | Ephemeral HMAC-SHA1 credential generation & `relay`-only enforcement verified; live relayed media requires owner-provisioned TURN server (`coturn` / Cloudflare TURN). |
| Feature flag enabled only on verified platforms | **PASS** | Enabled on Web (`isCallingSupported()`); disabled on iOS & Android (`false`) with safe route redirect. |
| No hardcoded sample call screens | **PASS** | Removed all hardcoded "Elena" Unsplash placeholders from `/call/audio` and `/call/video`. |
| External credential/device blockers documented | **PASS** | Documented transparently in `09_PLATFORM_TEST_MATRIX.md` §3. |

---

## 4. Remaining Work (Blocked on External Infrastructure / Hardware)

1. **Provision External TURN Server:** Configure `WEBRTC_TURN_URLS` and `WEBRTC_TURN_SHARED_SECRET` on a managed or self-hosted TURN server and run an end-to-end relayed call test with `call_relay_only: true`.
2. **Native iOS / Android WebRTC Build:** Add `expo-dev-client` + `react-native-webrtc` + native VoIP/background permissions (CallKit / Android ConnectionService), compile custom dev builds, verify Android-to-Web, Android-to-Android, and iOS-to-supported-client calls on physical hardware, and only then expand `isCallingSupported()` to native platforms.

---

**Phase Stop Notice:** `UPG-09` is complete within available local/web verification boundaries. Stopping here per Master Specification §5 and awaiting instruction before beginning `UPG-10`.
