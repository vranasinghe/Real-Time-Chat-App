# UPG-10 — Staged PostgreSQL BYTEA to S3-Compatible Object Storage Migration Plan

## 1. Storage Adapter Architecture (`backend/infra/objectStorage.js`)

Dateza's four binary media tables (`images`, `ephemeral_media`, `private_photos`, `encrypted_voice_notes`) now route through a unified pluggable `objectStorage` adapter supporting:

| Driver | Purpose | Configuration |
| --- | --- | --- |
| `postgres` (Default) | 100% backward-compatible legacy BYTEA mode | `OBJECT_STORAGE_DRIVER=postgres` (default when unset) |
| `local_fs` | Private local disk store for staging, local verification, and outage drills | `OBJECT_STORAGE_DRIVER=local_fs`, `OBJECT_STORAGE_LOCAL_DIR=<dir>` |
| `s3` | Production private S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, Backblaze B2) signed with AWS Signature Version 4 | `OBJECT_STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |

---

## 2. Security, Privacy & Encryption Guarantees

1. **Private Buckets Only:** All external object storage buckets must have public access blocked (`BlockPublicAcls`, `BlockPublicPolicy`).
2. **Authorized Retrieval:** Clients continue requesting `/api/private-photos/:id`, `/api/voice/:id`, and `/api/media/:id` so Dateza enforces live SQL membership, match active status, block status, and expiry checks on every request before reading bytes or issuing a short-lived SigV4 presigned URL (`createPresignedGetUrl`, clamped to `15s`–`300s`).
3. **Zero Attachment Keys in Storage Keys or URLs:** Object keys use the strict opaque template `dateza/<namespace>/<uuid>` (`buildObjectKey`). Encrypted attachment keys travel exclusively inside client-side E2EE message envelopes and NEVER appear in S3 keys, headers, or presigned URLs.
4. **Access Auditing (`media_access_audit`):** Every authorized retrieval of `private_photos` and `encrypted_voice_notes` records `(media_table, media_id, viewer_id, storage_driver, served_via, accessed_at)` with zero keys, URLs, or content.
5. **Retention Enforcement:** `cleanupExpiredVoiceNotes` and expiry sweeps delete externally stored objects (`deleteObject`) alongside PostgreSQL metadata rows.

---

## 3. Six-Stage Zero-Downtime Migration Procedure

### Stage 1 — Schema Preparation (Complete in `030_scalable_infra_and_storage.sql`)
- Additive columns (`storage_driver DEFAULT 'postgres'`, `storage_key`, `storage_sha256`, `storage_migrated_at`) added to all 4 tables without altering or removing `data BYTEA`.

### Stage 2 — Deploy Read-Compatible Code (Complete)
- `images.js`, `media.js`, `privatePhotos.js`, and `voiceNotes.js` all read via `objectStorage.readMediaBytes(row)`, seamlessly serving both legacy `postgres` rows and migrated `s3`/`local_fs` rows.

### Stage 3 — Provision Private Bucket & Dry-Run Backfill
- Provision private S3/R2 bucket with server-side encryption (SSE-S3 / SSE-KMS) and lifecycle expiry rules matching ephemeral TTLs.
- Run dry-run audit:
  ```bash
  OBJECT_STORAGE_DRIVER=s3 S3_ENDPOINT=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
    node backend/scripts/migrate-media-to-storage.js --dry-run
  ```

### Stage 4 — Copy, Verify SHA-256 & Switch Pointer (Legacy BYTEA Preserved)
- Run batched backfill via `backend/scripts/migrate-media-to-storage.js`:
  - Uploads each `storage_driver = 'postgres'` object to S3.
  - Downloads the uploaded object back and verifies `SHA-256(readBack) === SHA-256(source)` byte-for-byte.
  - Updates `storage_driver`, `storage_key`, `storage_sha256`, `storage_migrated_at` ONLY after checksum verification succeeds.
  - **Leaves `data BYTEA` intact** as an immediate automatic fallback!

### Stage 5 — Controlled Traffic Switch for New Uploads
- Set `OBJECT_STORAGE_DRIVER=s3` on `dateza-api` replicas. New uploads store bytes directly in S3 and store empty `Buffer.alloc(0)` in `data`.
- Monitor `dateza_media_ops_total{driver="s3",status="error|outage|checksum_mismatch"}` and `media_access_audit.served_via = 'fallback_bytea'` in Grafana for at least 7–14 days.

### Stage 6 — Owner-Approved Legacy BYTEA Cleanup (Blocked Pending Soak & Approval)
- **Do NOT delete legacy `data BYTEA` bytes automatically.**
- Only after Stage 4 reaches 100% verified coverage, Stage 5 soaks cleanly with zero S3 read errors, and the project owner approves a dedicated destructive cleanup migration (`-- destructive-approved`), zero out migrated legacy `BYTEA` payloads and run `VACUUM`.

---

## 4. Rollback Procedure

- **Immediate Write Rollback:** Set `OBJECT_STORAGE_DRIVER=postgres` and restart `dateza-api`. All new uploads return to PostgreSQL immediately; already-migrated objects continue serving from S3 (or fall back automatically to legacy `BYTEA` if S3 is degraded).
- **Pointer Rollback (for Stage 4 rows):** Because legacy `BYTEA` bytes are preserved, any row can be reverted instantly via `UPDATE <table> SET storage_driver = 'postgres' WHERE storage_migrated_at IS NOT NULL AND octet_length(data) > 0`.
