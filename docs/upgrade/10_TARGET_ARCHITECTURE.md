# UPG-10 — Target Scalable Architecture

## 1. Architectural Strategy: Pragmatic Modular Monolith

Dateza retains its **modular Node.js 22 + Express + Socket.IO backend** organized by clear domain boundaries (`auth`, `accountLifecycle`, `profiles`, `recommendations`, `swipes`, `matches`, `calls`, `voiceNotes`, `privatePhotos`, `ai`, `safety`, `notifications`, `admin`, `infra`).

- **No Microservices / Kafka / Kubernetes Overengineering:** Current workload, team footprint, and operational budget do not justify splitting into microservices or introducing Kafka/Kubernetes.
- **No Separate Python AI Service:** Current AI features (UPG-06 rule-based templates + external OpenAI-compatible HTTP provider adapter, UPG-05 optional Whisper HTTP transcription) do not run heavy local GPU inference. Introducing a separate Python service is deferred unless self-hosted model serving becomes an explicit product requirement.

---

## 2. Single-Instance vs. Multi-Instance Topology

### Mode A: Single-Instance Deployment (Default when `REDIS_URL` is Unset)
- One `dateza-api` web process (`node index.js`) + one independent `dateza-worker` background process (`node worker.js`) + PostgreSQL 18 (Neon / managed Postgres).
- Socket tickets, Socket.IO rooms, and presence counters run in local process memory.
- Background jobs (`notification_outbox`, media/voice expiry, demo expiry, stale calls, retention purges) run durably in `dateza-worker` so a sleeping/restarting web process does not halt background processing.
- **Limitation:** Cannot scale `dateza-api` past 1 replica without Redis because Socket.IO events and one-time socket tickets would be isolated per replica.

### Mode B: Horizontally Scaled Multi-Instance Deployment (`REDIS_URL` Configured)

```
                +-----------------------------------------------+
                |   TLS Load Balancer (Sticky WS Sessions)      |
                +----------------------+------------------------+
                                       |
               +-----------------------+-----------------------+
               v                                               v
  +--------------------------+                   +--------------------------+
  | dateza-api (Instance A)  |                   | dateza-api (Instance B)  |
  | Express + Socket.IO      |                   | Express + Socket.IO      |
  | /healthz /readyz /metrics|                   | /healthz /readyz /metrics|
  +------+--------+----------+                   +------+--------+----------+
         |        |                                     |        |
         |        +------------+           +------------+        |
         |                     v           v                     |
         |             +---------------------------+             |
         |             |  Redis (RESP2 / TLS)      |             |
         |             |  - Socket.IO Pub/Sub      |             |
         |             |  - Atomic Tickets (NX PX) |             |
         |             |  - TTL Presence Sets      |             |
         |             +---------------------------+             |
         v                                                       v
  +----------------------------------------------------------------------+
  |  PostgreSQL 18 (Primary Data Store, Transactional Outbox, Advisory   |
  |  Locks, Call State Machine, Indexes) + Optional PgBouncer Pooler     |
  +-----------------------------------+----------------------------------+
                                      ^
                                      |
  +-----------------------------------+----------------------------------+
  |  dateza-worker (1..N Replicas)                                       |
  |  - FOR UPDATE SKIP LOCKED notification_outbox delivery               |
  |  - pg_try_advisory_lock deduplicated periodic maintenance            |
  +-----------------------------------+----------------------------------+
                                      |
                                      v
  +----------------------------------------------------------------------+
  |  Private S3-Compatible Object Storage (AWS S3 / Cloudflare R2 /      |
  |  MinIO) — Encrypted Voice, Private Photos, Ephemeral Media, Images   |
  +----------------------------------------------------------------------+
```

---

## 3. Load-Balancer & Deployment Assumptions

1. **WebSocket Sticky Sessions:** When running >=2 `dateza-api` replicas with Socket.IO HTTP long-polling fallback (`transports: ["polling", "websocket"]`), the load balancer must enable sticky sessions (cookie or client IP hash) for `/socket.io/*` so polling upgrade handshakes hit the same replica.
2. **Cross-Instance Guarantees (Verified in `scalability.integration.test.js`):**
   - **Atomic One-Time Socket Tickets:** `POST /api/auth/socket-ticket` on Instance A can be redeemed on Instance B via `SET dateza:ticket:<jti> 1 PX <ttl> NX`; replaying the ticket on any instance is atomically rejected.
   - **Cross-Instance Event Delivery:** `emitToUsers` publishes onto Redis channel `dateza:rt:v1`; peer instances deliver locally to their connected `user:<id>` rooms with origin `INSTANCE_ID` deduplication.
   - **Cross-Instance Revocation:** `disconnectUser` (triggered by `logout-all`, password change, suspension, ban, deletion) publishes a `disconnect` command so live sockets on ALL replicas close immediately.
   - **Presence Expiration & Multi-Device Correctness:** Each connected socket registers `<INSTANCE_ID>:<socketId>` in Redis set `dateza:presence:<userId>` with `EXPIRE 120s`. A user remains online across instances while `SCARD > 0` and automatically goes offline if an instance crashes without clean shutdown.
3. **Graceful Degradation on Redis Outage:** Redis is a coordination accelerator, not a single point of failure for core REST persistence. If Redis disconnects, `/readyz` reports `redis.status = "degraded"` while returning HTTP `200` (DB healthy), REST messaging/auth/discovery keep working, and clients auto-reconnect when Redis returns.
