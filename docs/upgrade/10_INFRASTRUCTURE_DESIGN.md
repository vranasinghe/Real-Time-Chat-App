# UPG-10 — Infrastructure, Database Optimization & Observability Design

## 1. Distributed State & Redis Justification (`backend/infra/`)

Redis is introduced strictly for ephemeral, high-churn multi-instance coordination via a zero-dependency RESP2/TLS client (`backend/infra/redisClient.js`) and coordinator (`backend/infra/distributedState.js`):

| Concern | Implementation | Justification |
| --- | --- | --- |
| **Socket.IO Multi-Instance Backplane** | Redis `PUBLISH`/`SUBSCRIBE` on `dateza:rt:v1` (`backend/realtime.js`) | Required for >=2 API instances to deliver chat messages, calls, and instant suspension disconnects across replicas. |
| **One-Time Socket Tickets** | Atomic `SET dateza:ticket:<jti> 1 PX <ttl> NX` (`backend/session.js`) | Eliminates single-instance `Map` replay vulnerability behind a load balancer. |
| **Distributed Presence** | `SADD`/`SREM`/`SCARD` + `EXPIRE 120s` per user | Accurate multi-device online status across instances with automatic crash expiry. |
| **Durable Queues / Outbox** | **Kept in PostgreSQL** (`notification_outbox` + `FOR UPDATE SKIP LOCKED`) | Transactional atomicity with business writes; survives Redis outages with zero lost notifications. |

---

## 2. Background Workers (`backend/worker.js`)

- Separated from the web process (`npm --prefix backend run worker`).
- **Concurrency & Deduplication:**
  - `notification_outbox` uses PostgreSQL row locks (`FOR UPDATE SKIP LOCKED`) + stale-lock recovery (`120s`), safely supporting multiple concurrent worker replicas.
  - Periodic maintenance (`expired_media_cleanup`, `expired_demo_cleanup`, `retention_purge`, `stale_calls_cleanup`) is serialized across worker replicas using PostgreSQL session advisory locks (`pg_try_advisory_lock(847291043)`), so replica #2 skips cleanly instead of duplicating cleanup work.
- **Graceful Shutdown:** `SIGTERM`/`SIGINT` stops interval timers, awaits completion of any in-flight job, closes the PostgreSQL pool, and exits cleanly.
- **Dead-Letter Inspection:** `inspectDeadLetters({ limit })` provides bounded inspection of `notification_outbox` rows in `dead_letter` status without exposing private chat content.

---

## 3. Database Optimization & Query Plan Evidence (`030_scalable_infra_and_storage.sql`)

### Indexes Added in Migration `030`
1. `idx_profiles_discovery_eligible` — Partial index on `profiles (created_at DESC, id)` scoped to active, completed, verified, non-deactivated, non-demo members.
2. `idx_matches_active_user_a` & `idx_matches_active_user_b` — Partial indexes on active matches (`ended_at IS NULL`) for fast conversation listing and authorization lookups.
3. `idx_messages_match_id_desc` — Composite index on `messages (match_id, id DESC)` for keyset pagination and latest-message retrieval.
4. `idx_match_reads_user_match` — Composite index on `match_reads (user_id, match_id)` for read-receipt lookups.
5. `idx_user_blocks_blocked_blocker` — Reverse composite index for bidirectional block anti-joins.
6. `idx_user_reports_open_triage` — Partial index on open reports (`reviewed_at IS NULL`) ordered by `(severity, created_at ASC)`.

### Empirical `EXPLAIN (ANALYZE, BUFFERS)` Measurements (`backend/scripts/explain-queries.js`)
Executed on isolated PostgreSQL 18 against a seeded synthetic dataset (`500` eligible profiles, `250` active matches, `2,500` messages, `500` notifications, `50` open reports) after `ANALYZE`:

| Query Category | Execution Time | Planning Time | Rows | Observed Plan Nodes |
| --- | --- | --- | --- | --- |
| 1. Discovery eligible candidates | `3.492 ms` | `8.850 ms` | `60` | `Seq Scan(profiles/swipes/user_blocks)` (cost-optimal at 500 rows; `idx_profiles_discovery_eligible` engages as table grows past ~5K rows) |
| 2. Reciprocal recommendation pool fetch | `1.179 ms` | `0.271 ms` | `200` | `Seq Scan(profiles)` (500-row table fits in ~15 heap pages) |
| 3. Active match lookup for member | `0.171 ms` | `4.484 ms` | `41` | `Seq Scan(matches)` (250 rows) |
| 4. Conversation message pagination | **`0.162 ms`** | `3.998 ms` | `10` | **`Bitmap Index Scan(idx_messages_match_id_desc)`** + `Bitmap Heap Scan(messages)` |
| 5. Message read-state retrieval | `0.128 ms` | `1.845 ms` | `1` | `Seq Scan(match_reads)` (250 rows) |
| 6. Open moderation triage queue | `0.109 ms` | `3.706 ms` | `50` | `Seq Scan(user_reports)` (50 rows) |
| 7. Notification center retrieval | **`0.075 ms`** | `2.921 ms` | `25` | **`Index Scan(idx_notifications_user_created)`** |

All list endpoints enforce explicit bounded `LIMIT` caps (`discovery`, `matches`, `messages`, `notifications`, `calls/history`, `admin/reports`, `admin/audit-events`).

---

## 4. Observability & Prometheus Metrics (`backend/infra/metrics.js`)

### Structured Logging & Correlation IDs
- `requestContextMiddleware` assigns a UUID `X-Request-Id` (or accepts a validated caller `X-Request-Id`) on every request, echoes it in the response header, and attaches `request_id` to every structured JSON log line.
- **Strict Privacy Invariant:** Logs NEVER contain private message bodies, auth tokens, cookies, recovery codes, encryption keys, or raw passwords. Route paths in Prometheus labels are normalized (`/api/matches/:matchId/messages/:num`, `/api/images/:id`) to avoid high-cardinality label explosion and ID leakage.

### Health, Readiness & Prometheus Endpoints
- `GET /healthz`: Fast process liveness (`{ status: "ok", instance_id }`).
- `GET /readyz`: Checks PostgreSQL `SELECT 1`, reports live `pg_pool` stats (`total`, `idle`, `waiting`, `max`), Redis status (`disabled` | `ok` | `degraded`), object storage health, and process memory/socket snapshot. Returns `503` when PostgreSQL is unreachable.
- `GET /metrics`: Prometheus text exposition (`text/plain; version=0.0.4`), restricted to loopback (`127.0.0.1`/`::1`) unless `METRICS_TOKEN` Bearer auth is configured. Exposes:
  - `dateza_http_requests_total` & `dateza_http_request_duration_ms` histogram (`5ms`–`5000ms` buckets)
  - `dateza_sockets_connected` & `dateza_backplane_events_total`
  - `dateza_pg_pool_connections{state="total|idle|waiting"}`
  - `dateza_notification_outbox_depth{status=...}` & `dateza_notification_failures_total`
  - `dateza_worker_jobs_total{job,status}`
  - `dateza_ai_requests_total{feature,status}`
  - `dateza_media_ops_total{driver,op,status}`
  - `dateza_redis_errors_total{op}`
  - `process_resident_memory_bytes`, `nodejs_heap_used_bytes`, `dateza_uptime_seconds`

### Recommended Prometheus Scrape & Grafana Alerts
```yaml
scrape_configs:
  - job_name: dateza-api
    scrape_interval: 15s
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /run/secrets/dateza_metrics_token
    static_configs:
      - targets: ["dateza-api.internal:3000"]
```
Key Grafana dashboard panels: HTTP P95/P99 latency by route, 5xx error rate, `dateza_pg_pool_connections{state="waiting"} > 10` alert, `dateza_notification_outbox_depth{status="dead_letter"} > 0` alert, `dateza_sockets_connected`, RSS memory trend, and media storage outage counter.
