# UPG-09 — WebRTC REST & Socket.IO Signaling Contract

All calling endpoints and signaling events enforce authenticated, eligible accounts, active match membership, non-blocked status, demo isolation, and user-scoped Socket.IO delivery (`user:<id>`). **Unrestricted public signaling rooms are never used.**

---

## 1. REST Endpoints (`/api/calls`)

All 8 routes are registered in [`backend/test/eligibility.test.js`](../../backend/test/eligibility.test.js) with policy `eligible` (`authenticateToken` + `eligibility.requireEligible`).

| Method & Path | Rate Limit | Request Body / Query | Response | Error Codes |
| --- | --- | --- | --- | --- |
| `GET /api/calls/ice-config` | `60 / 10m` per user+IP | None | `200 { iceServers, iceTransportPolicy, turnConfigured, relayOnlyRequested, relayOnlyUnavailable, ttlSeconds, expiresAt }` (`Cache-Control: no-store`) | `401`, `403 not_eligible`, `429` |
| `POST /api/calls` | `30 / 10m` per user+IP | `{ match_id, call_type: "audio" \| "video" }` | `201 { call }` | `400`, `403 demo_forbidden \| blocked \| caller_calls_disabled \| callee_calls_disabled`, `404 match_not_found`, `409 call_busy \| relay_required_no_turn`, `429` |
| `GET /api/calls/active` | Global API limiter | None | `200 { call: CallRecord \| null }` (`Cache-Control: no-store`) | `401`, `403` |
| `GET /api/calls/history` | Global API limiter | `?match_id=<id>&limit=1..100` | `200 { calls: CallRecord[] }` (minimal metadata only; zero SDP/media) | `401`, `403` |
| `POST /api/calls/:callId/accept` | Global API limiter | `{ socket_id?: string }` | `200 { call }` | `400`, `403`, `404`, `409 invalid_transition \| forbidden_role \| relay_required_no_turn` |
| `POST /api/calls/:callId/decline` | Global API limiter | None | `200 { call }` | `400`, `403`, `404`, `409` |
| `POST /api/calls/:callId/cancel` | Global API limiter | None | `200 { call }` | `400`, `403`, `404`, `409` |
| `POST /api/calls/:callId/end` | Global API limiter | None | `200 { call }` | `400`, `403`, `404`, `409` |

---

## 2. Socket.IO Signaling Events (`backend/calls/signaling.js`)

### Security Middleware & Limits
- Every inbound `call:*` event re-validates live session (`session.loadSession`) and account eligibility (`eligibility.evaluate`).
- Sliding-window per-user rate limiter: `120` signaling events per `10s` (`CALL_SIGNAL_RATE_LIMIT`, returns `{ ok: false, code: "rate_limited" }`).
- SDP offers/answers must be valid objects containing `v=0` and `<= 65,536` bytes.
- ICE candidates must be valid objects with `candidate <= 4,096` bytes and integer `sdpMLineIndex` in `0..64` (or `null`).
- SDP and ICE forwarding verify `authorizeActiveCallForSignal(callId, userId)` (active call, active match `ended_at IS NULL`, `notBlocked`, participant membership) before routing exclusively to `user:<peerId>`.

### Client -> Server Events (All Support Ack Callback)

| Event | Payload | Ack Response |
| --- | --- | --- |
| `call:invite` | `{ match_id, call_type: "audio" \| "video" }` | `{ ok: true, call }` or `{ ok: false, code, error }` |
| `call:accept` | `{ call_id }` | `{ ok: true, call }` or `{ ok: false, code, error }` |
| `call:decline` | `{ call_id }` | `{ ok: true, call }` or `{ ok: false, code, error }` |
| `call:cancel` | `{ call_id }` | `{ ok: true, call }` or `{ ok: false, code, error }` |
| `call:offer` | `{ call_id, sdp: { type: "offer", sdp } }` | `{ ok: true }` or `{ ok: false, code, error }` |
| `call:answer` | `{ call_id, sdp: { type: "answer", sdp } }` | `{ ok: true }` or `{ ok: false, code, error }` |
| `call:ice-candidate` | `{ call_id, candidate: { candidate, sdpMid, sdpMLineIndex } }` | `{ ok: true }` or `{ ok: false, code, error }` |
| `call:state` | `{ call_id, state: "CONNECTING" \| "CONNECTED" \| "FAILED", reason? }` | `{ ok: true, call }` or `{ ok: false, code, error }` |
| `call:hangup` | `{ call_id }` | `{ ok: true, call }` or `{ ok: false, code, error }` |

### Server -> Client Events (User-Scoped Rooms Only)

| Event | Target Room(s) | Payload |
| --- | --- | --- |
| `call:invite` | `user:<calleeId>` | `{ call, caller_name }` |
| `call:ringing` | `user:<callerId>` | `{ call }` |
| `call:accepted` | `user:<callerId>` | `{ call }` |
| `call:answered_elsewhere` | `user:<calleeId>` (excluding accepting `socket.id`) | `{ call_id, match_id }` |
| `call:declined` | `user:<callerId>`, `user:<calleeId>` | `{ call }` |
| `call:cancelled` | `user:<callerId>`, `user:<calleeId>` | `{ call, reason }` |
| `call:missed` | `user:<callerId>`, `user:<calleeId>` | `{ call }` |
| `call:ended` | `user:<callerId>`, `user:<calleeId>` | `{ call, reason }` |
| `call:offer` | `user:<peerId>` | `{ call_id, from_user_id, sdp }` |
| `call:answer` | `user:<peerId>` | `{ call_id, from_user_id, sdp }` |
| `call:ice-candidate` | `user:<peerId>` | `{ call_id, from_user_id, candidate }` |
| `call:state` | `user:<callerId>`, `user:<calleeId>` | `{ call }` |

---

## 3. UPG-08 Notification Integration

- On `POST /api/calls` / `call:invite`, Dateza transactionally enqueues a persistent UPG-08 `incoming_call` notification (`dedupeKey: call:incoming:<callId>`, generic text + `/chat-thread?matchId=<matchId>`).
- On ring timeout (`MISSED`), Dateza transactionally enqueues a persistent UPG-08 `missed_call` notification (`dedupeKey: call:missed:<callId>`).
- Native VoIP push (APNs PushKit / Android high-priority FCM wake for background ringing) is **not** enabled without native development builds and remains cleanly disabled rather than simulated.
