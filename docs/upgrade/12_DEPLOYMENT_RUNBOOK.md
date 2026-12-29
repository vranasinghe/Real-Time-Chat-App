# UPG-12 — Deployment, Operations & Backup/Restore Runbook (`12_DEPLOYMENT_RUNBOOK.md`)

> **Safety Rule:** Do **not** deploy to or modify production services without explicit owner authorization. Use this runbook to provision an isolated staging environment first and verify all readiness gates in [`12_RELEASE_READINESS.md`](12_RELEASE_READINESS.md) before considering public production.

---

## 1. Environment Variable Reference

Authoritative template: [`backend/.env.example`](../../backend/.env.example) and [`mobile/.env.example`](../../mobile/.env.example).

| Category | Variable | Required | Notes / Security Rule |
| --- | --- | --- | --- |
| **Core** | `DATABASE_URL` | **Yes** | PostgreSQL connection string (`?sslmode=require` in staging/prod). Never commit. |
| **Core** | `JWT_SECRET` | **Yes** | 32+ random bytes. Rotating invalidates existing sessions. |
| **Core** | `NODE_ENV` / `PORT` / `CORS_ORIGIN` / `PUBLIC_BASE_URL` | **Yes (Prod)** | Comma-separated allowed web origins; strict HTTPS in staging/prod. |
| **Core** | `PG_POOL_MAX` / `LOG_LEVEL` / `INSTANCE_ID` | Optional | Default pool `10`; tune with PgBouncer for higher concurrency. |
| **Demo** | `DEMO_LOGIN_ENABLED` / `DEMO_ENVIRONMENT` | Off in prod | Keep `DEMO_LOGIN_ENABLED=false` on real member databases. Only set `DEMO_ENVIRONMENT=isolated` on a separate demo database. |
| **Email & OAuth** | `RESEND_API_KEY`, `MAIL_FROM`, `REQUIRE_EMAIL_VERIFICATION`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Staging/Prod | Keep `ALLOW_MOCK_GOOGLE_LOGIN` unset (automatically ignored in production). |
| **Admin & Metrics** | `ADMIN_ORIGIN`, `ADMIN_TOTP_KEY`, `METRICS_TOKEN` | Staging/Prod | `ADMIN_TOTP_KEY` (32+ chars) encrypts staff TOTP secrets — back up securely in vault; losing it locks out existing staff. `METRICS_TOKEN` protects `/metrics` off-loopback. |
| **Voice STT (`UPG-05`)** | `TRANSCRIPTION_PROVIDER`, `TRANSCRIPTION_ENDPOINT`, `TRANSCRIPTION_API_KEY`, `TRANSCRIPTION_MODEL`, `TRANSCRIPTION_TIMEOUT_MS` | Optional (Off) | Defaults to `disabled` (fail-closed `503`). |
| **AI (`UPG-06`)** | `AI_ENABLED`, `AI_*_ENABLED`, `AI_HOURLY_QUOTA`, `AI_DAILY_QUOTA`, `AI_PROVIDER`, `AI_PROVIDER_ENDPOINT`, `AI_PROVIDER_API_KEY`, `AI_PROVIDER_MODEL` | Optional | Defaults to deterministic `rule_based` (zero paid calls). External LLM requires explicit owner approval. |
| **Push (`UPG-08`)** | `EXPO_PUSH_ENABLED`, `EXPO_ACCESS_TOKEN`, `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | Optional (Off) | Disabled by default; requires EAS/FCM/APNs & RFC 8291 web-push sender adapter. |
| **WebRTC (`UPG-09`)** | `WEBRTC_STUN_URLS`, `WEBRTC_TURN_URLS`, `WEBRTC_TURN_SHARED_SECRET`, `WEBRTC_TURN_TTL_SECONDS` | Staging/Prod Calls | Shared secret stays strictly server-side; clients receive short-lived HMAC-SHA1 credentials (default 300s). |
| **Redis & S3 (`UPG-10`)** | `REDIS_URL`, `OBJECT_STORAGE_DRIVER`, `OBJECT_STORAGE_LOCAL_DIR`, `OBJECT_STORAGE_SIGNED_URL_TTL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Staging/Prod Scale | Set `REDIS_URL` whenever running 2+ API replicas; set `OBJECT_STORAGE_DRIVER=s3` with private bucket + block public access. |

---

## 2. Safe Staging & Production Checklists

### Staging Provisioning Checklist
- [ ] Dedicated staging PostgreSQL database (separate from production & demo DBs) with TLS (`?sslmode=require`) and point-in-time recovery enabled.
- [ ] Backend Web Service (`node index.js`, Node 22.x) deployed with health check `/readyz`.
- [ ] Separate Background Worker Service (`node worker.js`, Node 22.x) deployed against the same `DATABASE_URL` (never rely solely on a sleeping web dyno for outbox delivery or media cleanup).
- [ ] Redis instance configured via `REDIS_URL` (TLS `rediss://`) if testing multi-instance API replicas.
- [ ] Private S3/R2/MinIO bucket created with public access blocked, lifecycle cleanup policy configured, and `OBJECT_STORAGE_DRIVER=s3` verified.
- [ ] Frontend Web (`mobile/vercel.json`) deployed with first-party `/api/*` proxy and `EXPO_PUBLIC_BACKEND_URL` pointing to staging API.
- [ ] Admin Dashboard (`admin/`) deployed to separate origin (`ADMIN_ORIGIN`) with `ADMIN_TOTP_KEY` stored in secret manager.
- [ ] `METRICS_TOKEN` configured and Prometheus/Grafana scrape verified against `/metrics`.

### Production Additional Mandatory Gates (Currently BLOCKED)
- [ ] Independent third-party cryptographic and security audit completed and findings remediated.
- [ ] Physical Android & iOS QA + Firefox/Safari cross-browser QA signed off.
- [ ] Production TURN relay (`WEBRTC_TURN_URLS` + `WEBRTC_TURN_SHARED_SECRET`) verified across symmetric NATs.
- [ ] Live Expo Push (FCM/APNs) and RFC 8291 VAPID Web Push verified on real devices.
- [ ] Legal review of Privacy Policy, data retention periods, and adult age-assurance obligations completed.
- [ ] Redis-backed rate limiting / edge WAF and PgBouncer connection pooling configured.

---

## 3. Database Migration Runbook

Migrations live in `backend/migrations/` (`001`–`003`, `006`–`030`, `28` active files) and are tracked transactionally in `schema_migrations` (`backend/db.js`).

1. **Pre-Migration Backup:** Take an explicit snapshot / `pg_dump` before deploying any release with new migrations.
2. **Dry-Run on Clone:** Restore latest staging/prod snapshot into an isolated scratch DB and boot `backend` against it to verify migrations apply cleanly with zero lock timeouts.
3. **Additive-Only Rule:** All UPG migrations (`021`–`030`) are strictly additive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`). Existing application code continues working during rolling restarts.
4. **Rollback / Forward-Recovery Strategy:**
   - Application rollback: redeploy prior container/commit while keeping additive columns/tables intact.
   - Destructive schema revert is discouraged in production; if a bad data migration occurs, restore from the pre-migration snapshot using §5 below.

---

## 4. Health Checks & Rollback Procedure

- **Liveness:** `GET /healthz` -> HTTP `200` (`{ "status": "ok" }`) when Node.js event loop is alive.
- **Readiness:** `GET /readyz` -> HTTP `200` when PostgreSQL connectivity, pool stats, optional Redis backplane, and object storage health succeed (`503` if DB is unreachable).
- **Metrics:** `GET /metrics` (loopback or `Authorization: Bearer $METRICS_TOKEN`) -> Prometheus text format covering HTTP latency histograms, active sockets, PG pool utilization (`total`/`idle`/`waiting`), notification outbox depth, worker jobs, AI latency/errors, and media storage ops.
- **Object Storage Rollback:** `OBJECT_STORAGE_DRIVER` supports transparent fallback reads from legacy PostgreSQL `BYTEA` rows; never purge legacy `BYTEA` columns until staged migration (`node backend/scripts/migrate-media-to-storage.js --verify`) passes and owner approves cleanup.

---

## 5. Verified Backup & Restore Procedure (Actual Drill Evidence)

### Procedure
```sh
# 1. Logical encrypted-transport backup
pg_dump --no-owner --no-privileges --format=plain "$DATABASE_URL" > backup_$(date -u +%Y%m%dT%H%M%SZ).sql
sha256sum backup_*.sql

# 2. Restore into an ISOLATED target database (never overwrite production directly)
psql "$ISOLATED_RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -f backup_*.sql
```

### Actual Recorded Restore Drill (`node backend/scripts/verify-backup-restore.js`)
Executed during `UPG-12` against a local isolated PostgreSQL 18 cluster (`dateza_test` -> `dateza_restore_verify`, zero production data touched):

| Metric | Verified Result |
| --- | --- |
| **Exit Status** | `0` (`"ok": true`) |
| **Source -> Restored DB** | `dateza_test` -> `dateza_restore_verify` |
| **Schema Migrations Preserved** | **28 / 28** (`001`–`003`, `006`–`030`) |
| **Dump Size & Integrity** | `128,683` bytes (`SHA-256: 9ed1ec3c660c8cba...`) |
| **Backup (`pg_dump`) Duration** | `407.5 ms` |
| **Restore (`psql`) Duration** | `769.0 ms` |
| **E2EE Ciphertext Preservation** | **Verified (`true`)** — encrypted message envelopes intact bit-for-bit |
| **Media SHA-256 Fidelity** | **Verified (`true`)** — binary media digest matched post-restore |
| **Call & Notification Records** | **Verified (`true`)** — call history, notifications & outbox intact |

### Recovery Objectives & Component Recovery
- **Target Staging/MVP RPO / RTO:** Automated daily snapshots + WAL PITR (target RPO <= 15 minutes on managed Neon/RDS; target RTO <= 30 minutes for DB + service redeploy).
- **Media Recovery:** Enable bucket versioning + cross-region replication on S3/R2 before purging legacy PostgreSQL `BYTEA` rows.
- **Worker Recovery:** `notification_outbox` automatically reclaims `processing` rows whose `locked_at` exceeds `120s` after a worker crash (`FOR UPDATE SKIP LOCKED`), and periodic cleanup jobs release PostgreSQL advisory locks immediately upon connection drop.
- **Configuration Recovery:** Store `JWT_SECRET`, `ADMIN_TOTP_KEY`, `WEBRTC_TURN_SHARED_SECRET`, S3 credentials, and VAPID/API keys in an encrypted secret manager with versioned audit history (never in Git).
