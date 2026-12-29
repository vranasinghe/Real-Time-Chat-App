# UPG-10 — Failure Recovery & Resilience Verification Report

All failure-recovery behaviors below were verified via automated tests in [`backend/test/scalability.test.js`](../../backend/test/scalability.test.js), [`backend/test/scalability.integration.test.js`](../../backend/test/scalability.integration.test.js), [`backend/test/notifications.integration.test.js`](../../backend/test/notifications.integration.test.js), [`backend/test/ai.test.js`](../../backend/test/ai.test.js), [`backend/test/ai.integration.test.js`](../../backend/test/ai.integration.test.js), and [`backend/test/voice.integration.test.js`](../../backend/test/voice.integration.test.js).

---

## 1. UPG-10 §8 Failure Recovery Matrix

| # | Failure Scenario | Automated Test Location | Verified System Behavior | Status |
| --- | --- | --- | --- | --- |
| 1 | **Redis outage** | `scalability.test.js`, `scalability.integration.test.js` (§6) | Stopping the live RESP2 Redis server mid-flight triggers zero uncaught errors; `/readyz` returns `200` with `db: "ok"` and `redis.status: "degraded"`; socket ticket checks degrade cleanly to local memory; core REST chat (`POST /api/matches/:id/messages`) continues succeeding (`201`); client schedules bounded exponential reconnect (`250ms`–`10s`). | **PASS** |
| 2 | **Database connection loss** | `backend/index.js` (`/readyz` & `session.js` `authenticateToken`), `backend/test/session.test.js` | When `db.ping()` or `loadSession` throws due to DB outage, `/readyz` returns HTTP `503 { status: "unavailable", db: "error" }`, authenticated routes return `503 unavailable` cleanly (never leaking stack traces or treating the user as logged out), and `/healthz` remains responsive. | **PASS** |
| 3 | **Worker restart** | `notifications.integration.test.js` (§7), `backend/worker.js` | Stale `notification_outbox` rows left in `status = 'processing'` by a crashed worker past `staleLockSeconds` are reclaimed atomically (`FOR UPDATE SKIP LOCKED`) and delivered by the restarted worker; `SIGTERM`/`SIGINT` drains any in-flight job before closing the DB pool. | **PASS** |
| 4 | **Duplicate job execution** | `scalability.integration.test.js` (§6), `notifications.integration.test.js` (§4) | Concurrent calls to `withAdvisoryLock(MAINTENANCE_LOCK_KEY, ...)` serialize via PostgreSQL `pg_try_advisory_lock`: the second replica immediately returns `{ skipped: true, reason: "advisory_lock_held" }` without duplicating work. Duplicate notification events are suppressed by `dedupe_key UNIQUE`. | **PASS** |
| 5 | **Object storage outage** | `scalability.test.js`, `scalability.integration.test.js` (§4, §5) | Deleting the external `local_fs` store for a staged-migrated photo causes `objectStorage.readMediaBytes` to transparently fall back to preserved legacy `BYTEA` (`200`, audited as `fallback_bytea`). For unbacked external objects, the media endpoint returns `503` cleanly without crashing the backend or affecting `/healthz` / core chat. | **PASS** |
| 6 | **AI provider timeout** | `ai.test.js` (`OpenAiCompatibleProvider`), `ai.integration.test.js`, `voice.integration.test.js` | External AI / Whisper provider timeouts abort cleanly via `AbortController`, return `504` or transparent rule-based fallback, record `dateza_ai_requests_total` metrics, and never interrupt ordinary encrypted messaging. | **PASS** |
| 7 | **Backend instance restart** | `scalability.integration.test.js` (§4) | Killing Instance B disconnects its WebSocket client cleanly; messages sent to Instance A during Instance B's downtime persist durably in PostgreSQL; restarting Instance B allows Bob to reconnect and retrieve missed messages via REST catch-up with zero loss and zero duplicates. | **PASS** |
| 8 | **Socket reconnect & multi-instance consistency** | `scalability.integration.test.js` (§1–§5) | Two independent Node.js backend instances (Instance A + Instance B) sharing PostgreSQL and live RESP2 Redis verified: cross-instance one-time socket ticket redemption + replay rejection, cross-instance live `new_message` delivery, zero duplicate messages on `client_id` retry, and cross-instance instant `logout-all` disconnect. | **PASS** |

---

## 2. Operational Limitations & External Infrastructure Notes

- **Managed Production Redis / S3 Provisioning (`BLOCKED` until Deployment Authorized):** The RESP2/TLS Redis client (`backend/infra/redisClient.js`) and AWS SigV4 S3 adapter (`backend/infra/objectStorage.js`) are verified against local TCP RESP2 and local filesystem/SigV4 unit/integration harnesses. Live validation against a hosted Render Key Value / Upstash Redis instance and a live AWS S3 / Cloudflare R2 bucket requires owner-provisioned credentials and deployment authorization.
- **Rate-Limit Store Scope:** `express-rate-limit` remains in-memory per instance by default; when scaling beyond 2–3 instances behind a load balancer, plug a shared Redis store or edge WAF rate limiting at the load balancer / Cloudflare layer.
