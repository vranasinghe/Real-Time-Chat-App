# UPG-09 — Server-Authorized Call State Machine

Implemented in [`backend/calls/stateMachine.js`](../../backend/calls/stateMachine.js) and enforced transactionally inside PostgreSQL (`FOR UPDATE`) by [`backend/calls/service.js`](../../backend/calls/service.js).

---

## 1. States

| Category | States | Description |
| --- | --- | --- |
| **Active (Non-Terminal)** | `CREATED`, `RINGING`, `ACCEPTED`, `CONNECTING`, `CONNECTED` | Call is live or in setup. Only one active call may exist per match or per participant at any instant. |
| **Terminal (Immutable)** | `DECLINED`, `CANCELLED`, `MISSED`, `FAILED`, `ENDED` | Final persisted outcome. Once entered, **no further transitions are permitted** (even by `system`). |

---

## 2. Allowed Transitions & Actor Role Authorization

| Current State | Target State | Allowed Actor Role(s) | Side Effects |
| --- | --- | --- | --- |
| `CREATED` | `RINGING` | `caller`, `system` | Sets `ringing_at`; enqueues UPG-08 `incoming_call`; schedules ring timeout (`45s` default). |
| `CREATED` | `CANCELLED` | `caller`, `system` | Sets `ended_at`, `end_reason`; clears ring timer. |
| `CREATED` | `MISSED` | `system` | Sets `ended_at`, `end_reason = 'timeout'`; enqueues UPG-08 `missed_call`. |
| `CREATED` | `FAILED` | `caller`, `callee`, `system` | Sets `ended_at`, `end_reason`. |
| `RINGING` | `ACCEPTED` | **`callee` only** | Sets `accepted_at`, `accepted_device_socket_id`; clears ring timer; emits `call:accepted` to caller and `call:answered_elsewhere` to callee's other sockets. |
| `RINGING` | `DECLINED` | **`callee` only** | Sets `ended_at`, `end_reason = 'declined'`; clears ring timer; emits `call:declined`. |
| `RINGING` | `CANCELLED` | **`caller` or `system`** | Sets `ended_at`, `end_reason`; clears ring timer; emits `call:cancelled`. |
| `RINGING` | `MISSED` | **`system` only** | Triggered by ring timeout or `worker.js` sweep; emits `call:missed`; enqueues UPG-08 `missed_call` for callee. |
| `RINGING` | `FAILED` | `caller`, `callee`, `system` | Sets `ended_at`, `end_reason`. |
| `ACCEPTED` | `CONNECTING` | `caller`, `callee`, `system` | Triggered automatically on first SDP `call:offer` / `call:answer` or `call:state`. |
| `ACCEPTED` | `CONNECTED` | `caller`, `callee`, `system` | Sets `connected_at = COALESCE(connected_at, NOW())`. |
| `ACCEPTED` | `CANCELLED` | `caller`, `system` | Terminates pre-media call cleanly (`duration_seconds = NULL`). |
| `ACCEPTED` | `ENDED` / `FAILED` | `caller`, `callee`, `system` | Sets `ended_at`, `duration_seconds = NULL` (never connected). |
| `CONNECTING` | `CONNECTED` | `caller`, `callee`, `system` | Sets `connected_at = COALESCE(connected_at, NOW())`; emits `call:state`. |
| `CONNECTING` | `ENDED` / `FAILED` | `caller`, `callee`, `system` | Sets `ended_at`, `duration_seconds = NULL`. |
| `CONNECTED` | `ENDED` / `FAILED` | `caller`, `callee`, `system` | Sets `ended_at` and server-computed `duration_seconds = round((ended_at - connected_at) / 1000)`. |
| *Any Terminal* | *Any State* | **NONE (Rejected `409 invalid_transition`)** | Terminal states are strictly immutable. |

---

## 3. Concurrency & Race Handling

1. **Pair Locking on Initiation:** `initiateCall` calls `lockPair(q, callerId, calleeId)` inside a PostgreSQL transaction before checking `calls` busy status, eliminating simultaneous call-glare races where Alice and Bob click "Call" at the exact same millisecond.
2. **Database Partial Unique Index (`029_webrtc_calling.sql`):**
   ```sql
   CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_active_match
     ON calls (match_id)
     WHERE state IN ('CREATED', 'RINGING', 'ACCEPTED', 'CONNECTING', 'CONNECTED');
   ```
   Guarantees at the database constraint layer that at most one active call exists for a match.
3. **Row-Level Lock on Transitions:** Every state change locks `SELECT * FROM calls WHERE id = $1 FOR UPDATE` before validating the transition so concurrent `accept` + `cancel` or dual-device `accept` races serialize deterministically (first commit wins; second gets `409 invalid_transition` / `call:answered_elsewhere`).

---

## 4. Safety & Session Termination Hooks

Active calls are immediately transitioned (`CREATED|RINGING -> CANCELLED`, `ACCEPTED|CONNECTING|CONNECTED -> ENDED`) and broadcast to peers whenever any of the following occur:

| Trigger | Source File | `end_reason` |
| --- | --- | --- |
| Member blocks peer (`POST /api/safety/blocks`) | `backend/safetyRoutes.js` | `blocked` |
| Member unmatches peer (`DELETE /api/matches/:matchId`) | `backend/safetyRoutes.js` | `unmatched` |
| Admin suspends or bans member | `backend/admin/accounts.js` | `account_suspended` |
| `POST /api/auth/logout-all`, password change, password reset | `backend/accountSecurity.js` | `session_revoked` |
| Account deactivation (`POST /api/account/deactivate`) | `backend/accountLifecycle.js` | `account_deactivated` |
| Deletion request (`POST /api/account/delete-request`) | `backend/accountLifecycle.js` | `account_closing` |
| Ring timeout (`45s`) or stalled `ACCEPTED`/`CONNECTING` (`90s`) | `backend/calls/service.js` + `backend/worker.js` | `timeout` / `connection_timeout` |
