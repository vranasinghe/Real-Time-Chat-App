# UPG-10 — Controlled Synthetic Load Test Report

All measurements below were captured directly by executing [`backend/scripts/load-test.js`](../../backend/scripts/load-test.js) against a real local Dateza Express + Socket.IO server and an isolated throwaway PostgreSQL 18 cluster. Zero numbers are estimated or fabricated.

---

## 1. Test Environment, Hardware & Workload Specification

- **Machine Hardware:** 13th Gen Intel Core i9-13900HX (32 logical CPUs), `31.75 GB` RAM, Windows 11 x64 (`win32`)
- **Runtime:** Node.js `v24.16.0`, PostgreSQL `18` (local loopback `127.0.0.1:54333`)
- **Backend Configuration:** Single `dateza-api` process, `PG_POOL_MAX=20`, all 28 active migrations (`001`–`003`, `006`–`030`) applied, `ANALYZE` executed prior to load
- **Seeded Dataset:** `100` eligible member profiles, `50` active mutual matches
- **Per-Client Mixed Workload Burst:** Each concurrent simulated client executes:
  1. `GET /api/profiles/discovery?limit=15` (reciprocal recommendation engine)
  2. `GET /api/matches` (conversation list + read states)
  3. `GET /api/notifications?limit=15` (server-backed notification center)
  4. `POST /api/matches/:matchId/messages` (transactional message insert + UPG-08 notification outbox insert + Socket.IO `new_message` delivery)
  5. Every 5th client additionally fires a deliberate duplicate retry with the identical `client_id` to verify idempotency under concurrency (`duplicate_messages_on_retry` must equal `0`).
- **Live Socket.IO Delivery Probes:** `20` live WebSocket receiver clients connected simultaneously during every stage to measure real-time `new_message` delivery latency and loss.

---

## 2. Staged Load Test Results (50 / 100 / 250 / 500 Concurrent Clients)

| Metric | 50 Clients | 100 Clients | 250 Clients | 500 Clients |
| --- | ---: | ---: | ---: | ---: |
| **Total HTTP Requests** | `210` | `420` | `1,050` | `2,100` |
| **Stage Wall Duration** | `1,025.5 ms` | `1,096.9 ms` | `2,031.0 ms` | `3,697.4 ms` |
| **Measured Throughput** | **`204.8 req/s`** | **`382.9 req/s`** | **`517.0 req/s`** | **`568.0 req/s`** |
| **HTTP Errors (`>= 400` or net)** | `0` (`0.0%`) | `0` (`0.0%`) | `0` (`0.0%`) | `0` (`0.0%`) |
| **HTTP Latency P50** | `139.19 ms` | `162.32 ms` | `358.32 ms` | `677.15 ms` |
| **HTTP Latency P95** | `403.51 ms` | `327.37 ms` | `624.84 ms` | `1,210.92 ms` |
| **HTTP Latency P99** | `517.95 ms` | `343.60 ms` | `708.68 ms` | `1,388.12 ms` |
| **HTTP Latency Max** | `519.81 ms` | `345.89 ms` | `722.76 ms` | `1,420.99 ms` |
| **Socket Delivery (Sent / Recv / Loss)** | `20 / 20 / 0` | `20 / 20 / 0` | `20 / 20 / 0` | `20 / 20 / 0` |
| **Socket Delivery Latency P50** | `119.96 ms` | `155.67 ms` | `329.82 ms` | `599.71 ms` |
| **Socket Delivery Latency P95** | `142.77 ms` | `164.86 ms` | `333.14 ms` | `604.95 ms` |
| **Socket Delivery Latency P99** | `152.99 ms` | `166.11 ms` | `335.91 ms` | `606.32 ms` |
| **Duplicate Messages on Retry** | **`0`** | **`0`** | **`0`** | **`0`** |
| **Process Memory (RSS / Heap)** | `122.8 / 40.1 MB` | `181.3 / 34.7 MB` | `275.7 / 107.1 MB` | `347.9 / 170.5 MB` |
| **Process CPU (User / System)** | `578 / 266 ms` | `860 / 328 ms` | `1,625 / 360 ms` | `3,141 / 609 ms` |
| **PG Pool (`max` / peak total / peak waiting)** | `20 / 20 / 36` | `20 / 20 / 129` | `20 / 20 / 381` | `20 / 20 / 827` |
| **Outbox Backlog (Pending / Drained)** | `50 / 50` | `100 / 100` | `250 / 250` | `500 / 500` |

---

## 3. Verified Capacity & Observed Bottlenecks

1. **Zero Data Integrity Failures Across All Stages:** Across all `3,780` mixed concurrent requests up to `500` simultaneous burst clients, Dateza recorded **0 HTTP errors**, **0 lost real-time Socket.IO messages**, **0 duplicate messages under explicit `client_id` retries**, and 100% worker drain of the `notification_outbox` backlog.
2. **Primary Bottleneck — PostgreSQL Connection Pool Queuing:** At `PG_POOL_MAX=20`, throughput climbs cleanly from `204.8 req/s` (50 clients) to `517.0 req/s` (250 clients) and begins plateauing at **`568.0 req/s`** (500 clients) because `pg_pool.peak_waiting` rises from `36` -> `129` -> `381` -> `827`. Every authenticated REST request currently executes a full `loadSession` database query plus the endpoint's own query(ies), making pool checkout wait time the dominant component of P95/P99 latency above 250 concurrent burst requests.
3. **Memory Headroom:** RSS grew linearly from `122.8 MB` to `347.9 MB` (V8 heap `170.5 MB`) under 500 simultaneous in-flight request contexts + 20 live sockets — well within a 512 MB–1 GB container, though larger production deployments should budget >=1 GB RAM per replica when scaling WebSocket connections.
4. **Scope Caveat (Truthfulness §4.5):** These measurements reflect local loopback latency (`< 1 ms` RTT) on a 32-thread desktop CPU with a 100-user seeded database — they do **not** guarantee identical throughput on a free-tier 0.1–0.5 vCPU Render dyno or over remote WAN latency to Neon Postgres. Re-run `node backend/scripts/load-test.js` against staging infrastructure before making production SLA commitments.

---

## 4. Reproduction Command

```bash
node backend/scripts/load-test.js
# Optional custom stages or pool size:
PG_POOL_MAX=30 LOAD_STAGES=50,100,250,500 node backend/scripts/load-test.js
```
