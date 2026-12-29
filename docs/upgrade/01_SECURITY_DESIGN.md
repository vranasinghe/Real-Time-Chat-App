# UPG-01 — Security, Privacy & Account Lifecycle Design

- **Phase:** `UPG-01`
- **Branch:** `upgrade/01-security-privacy`
- **Baseline:** `origin/main` (`e2ec9ac69313e2fcf65e54f160e27bc6d5843073`)
- **Migration:** `backend/migrations/021_security_and_account_lifecycle.sql` (strictly additive, zero destructive DDL)

---

## 1. Architecture & Security Changes

### 1.1 Authentication, Session & Socket Hardening
1. **Immediate Socket Revocation (`RISK-02`):**
   - `backend/accountSecurity.js`: Call `disconnectUser(req.app.get("socketio"), userId)` after committing `token_version + 1` in `POST /api/auth/password-reset/confirm`, `POST /api/auth/change-password`, and `POST /api/auth/logout-all`.
   - `backend/oauth.js`: Call `disconnectUser(req.app.get("socketio"), user.id)` after reclaiming an unverified pre-existing account in `memberForGoogle()`.
2. **Per-IP Credential Stuffing Protection (`RISK-22`):**
   - `backend/auth.js`: Add `loginIpLimiter` (default 30 failed attempts / 15m per IP, configurable via `LOGIN_IP_RATE_LIMIT`, `skipSuccessfulRequests: true`) alongside existing per-`${email}|${ip}` `loginLimiter` (10 / 15m).
3. **Domain-Separated OTP HMAC Key (`RISK-24`):**
   - `backend/accountSecurity.js`: Derive a dedicated 32-byte subkey via `crypto.hkdfSync("sha256", config.jwtSecret, "", "dateza-auth-code-v1", 32)` rather than using raw `config.jwtSecret`.
4. **Demo DoS & Mutation Hardening (`RISK-01`, `RISK-10`):**
   - `backend/demo.js`: Preload `ivy-tennis.png` once at startup (eliminating synchronous `fs.readFileSync()` inside active DB transactions), lazily purge expired rooms, and enforce a global active-room cap (`DEMO_MAX_ACTIVE_ROOMS`, default `100`, returning `503 demo_capacity_reached` when full).
   - `backend/onboarding.js`: Reject `req.account.is_demo` with `403` on `PATCH /api/onboarding/:step` and `POST /api/onboarding/complete`.
5. **Media Read/Upload DoS & Range Slicing (`RISK-03`, `RISK-16`):**
   - `backend/images.js`: Apply `readLimiter` (`IMAGE_READ_RATE_LIMIT`, default 300/min/IP) to `GET /api/images/:id`.
   - `backend/media.js`: Apply `readLimiter` to `GET /api/media/:id`; enforce 5 MB `Content-Length` pre-check for `purpose=chat` before buffering 25 MB; serve HTTP `Range` slices via PostgreSQL `substring(data FROM $2 FOR $3)` so Postgres never loads a 25 MB blob into Node heap per range chunk.
6. **Database TLS & Host Hardening (`RISK-19`, `RISK-21`):**
   - `backend/db.js`: Default SSL certificate verification to strict (`rejectUnauthorized: true`) unless `DATABASE_SSL_ALLOW_SELF_SIGNED=true` is explicitly opted in; support optional `DATABASE_CA_CERT`.
   - `render.yaml`: Pin `PUBLIC_BASE_URL: https://real-time-chat-app-qsrn.onrender.com`.

### 1.2 Member Privacy & Response Contract Minimization
- **Remove full `birthdate` from all cross-member responses:**
  - `backend/profiles.js`: Remove `"birthdate"` from `PUBLIC_PROFILE_FIELDS` and `PROFILE_FIELDS`; return computed integer `age` (UTC years via `AGE_YEARS`). Respect `privacy_settings.show_city` (strip `city` when `false`), `privacy_settings.show_online_status` (mask `is_online` as `false` when `false`), and `privacy_settings.discoverable` (exclude from `GET /api/profiles/discovery` when `false`).
  - `backend/matches.js`: Return `age` (not `birthdate`) in `other_user` for `GET /api/matches`, `GET /api/matches/conversations`, `POST /api/matches`, and `POST /api/matches/quick`, passed through `toPublicProfile()`. Respect `privacy_settings.read_receipts` (suppress `other_last_read_message_id` and skip emitting `messages_read` to the peer when disabled).
  - `backend/swipes.js`: Return `age` (not `birthdate`) in `activeMatch.profile`, passed through `toPublicProfile()`.
  - `backend/index.js`: Skip `status_change` online broadcasts and `is_online = true` visibility when `privacy_settings.show_online_status === false`.
- **Self-only fields preserved:** A signed-in member's own `/api/auth/me` and `/api/onboarding` responses retain their own `birthdate`, `email`, `privacy_settings`, and `verification` summary while still stripping `password` and `token_version`.

### 1.3 Adult Eligibility & Extensible Identity/Age Assurance Model
- **Self-declared age limitation (explicitly documented):** Current 18+ eligibility (`backend/age.js` + `backend/eligibility.js`) relies on self-declared date of birth locked upon onboarding. It cannot independently verify legal identity or prevent false birthdate entry without an external age/identity assurance provider.
- **Extensible Verification Status Model (`backend/verification.js` + Migration `021`):**
  - Distinct, non-conflated status channels stored on `profiles` + `verification_attempts`:
    - `email_verified`: boolean (`email_verified_at IS NOT NULL`)
    - `identity_status`: `'unverified' | 'pending' | 'verified' | 'failed'`
    - `age_assurance_status`: `'self_declared' | 'pending' | 'verified' | 'failed'`
    - `verified_badge_eligible`: `true` **only** when `identity_status === 'verified' && age_assurance_status === 'verified'` (never displays a verified identity badge without verified evidence).
  - **Privacy-preserving external provider interface (`backend/verification.js`):**
    - Abstract contract: `startSession({ userId, kind })`, `verifyWebhook(headers, rawBody)`, `parseAttestation(payload)` returning only minimized attestation metadata (`status`, `provider`, `external_ref`, `assured_adult`, `failure_reason`) — **never storing raw government ID scans or biometric templates**.
    - Default implementation: `DisabledVerificationProvider` failing closed with `503 verification_provider_unconfigured`. No paid provider activated; no sensitive documents collected; facial age estimation explicitly prohibited as sole eligibility decision.

### 1.4 Account Lifecycle & Retention Matrix (`backend/accountLifecycle.js`, mounted at `/api/account`)

#### New Additive Routes (All Registered in `backend/test/eligibility.test.js`)

| Method | Path | Policy | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/account/status` | `session` | Current standing, deactivation/deletion timestamps, verification summary, privacy settings, and policy consent status |
| `GET` | `/api/account/verification` | `session` | Non-conflated verification statuses (email, identity, age assurance) & provider availability |
| `GET` | `/api/account/privacy` | `session` | Member's current privacy settings |
| `PATCH` | `/api/account/privacy` | `session` | Update `show_online_status`, `show_city`, `discoverable`, `read_receipts` (blocks `is_demo`) |
| `GET` | `/api/account/consents` | `session` | Accepted vs required `POLICY_VERSIONS` (`terms`, `privacy`) |
| `POST` | `/api/account/consents` | `session` | Record re-acceptance of current `POLICY_VERSIONS` (blocks `is_demo`) |
| `POST` | `/api/account/deactivate` | `session` | Sets `deactivated_at = NOW()`, bumps `token_version`, disconnects all sockets, clears web cookie (blocks `is_demo`) |
| `POST` | `/api/account/reactivate` | `session` | Clears `deactivated_at = NULL` for an active member (blocks `is_demo`) |
| `POST` | `/api/account/delete-request` | `session` | Requires current password (for password accounts); sets `status = 'pending_deletion'`, `deletion_requested_at = NOW()`, `deletion_scheduled_for = NOW() + graceDays`, bumps `token_version`, disconnects sockets (blocks `is_demo`) |
| `POST` | `/api/account/delete-cancel` | `session` | Cancels `pending_deletion` before scheduled purge, restores `status = 'active'` (blocks `is_demo`) |
| `GET` | `/api/account/export` | `session` | Rate-limited (5/hr) JSON export of member's own data only (`Cache-Control: no-store`, blocks `is_demo`) |

#### Data Deletion, Retention & Anonymization Policy Matrix

| Data Category | On Deactivation | On Deletion Request (`pending_deletion`) | On Final Purge (`purgeExpiredDeletions`) | Status / Open Owner Decision |
| --- | --- | --- | --- | --- |
| `profiles` PII (`name`, `email`, `bio`, `birthdate`, `photos`, `city`, `interests`, `password`) | Hidden from discovery/matching; kept for reactivation | Hidden from all dating features; sockets closed | **Deleted / scrubbed** (`status = 'deleted'`, PII wiped/anonymized, `password` randomized) | Approved design |
| `images` (owned profile uploads) | Retained | Retained during grace period | **Hard-deleted** | Approved design |
| `private_photos` & `private_photo_shares` | Shares hidden (`candidateSql` fails) | Shares hidden | Hard-deleted unless referenced by open `user_reports` (soft-deleted until report closes, then purged) | Approved design |
| `ephemeral_media` & `stories` | Hidden | Hidden | **Hard-deleted** (already 12h TTL) | Approved design |
| `swipes`, `matches`, `match_reads`, `user_preferences`, `auth_codes`, `oauth_exchange_codes`, `encryption_keys`, `encryption_backups`, `user_blocks` | Retained (hidden from matching) | Retained during grace period | **Hard-deleted** (or `CASCADE` / explicit scrub); sent messages deleted on finalization | **Owner decision needed:** confirm whether counterpart's copy of historical chat messages should be deleted or tombstoned as `"Deleted account"` |
| `user_reports` & `audit_events` | Retained | Retained | **Retained (anonymized target/reporter link)** for legal/safety & anti-abuse integrity | **Owner decision needed:** specify statutory retention duration (e.g., 1–3 years) for closed safety reports and audit logs |
| `privacy_consents` & `account_lifecycle_events` | Retained | Retained | **Retained** (consent & deletion proof without personal profile content) | **Owner decision needed:** confirm legal proof-of-consent retention duration |

### 1.5 Encryption Audit & Client/Server Hardening
- **Protocol unchanged:** Preserves `@noble` X25519 + HKDF-SHA256 + ChaCha20-Poly1305 with 32-byte key commitments and context-bound AAD. No custom ratchet introduced.
- **Forward-secrecy limitation:** Static X25519 identity keys do not provide per-message forward secrecy or post-compromise security. Any future Double Ratchet migration requires a formally reviewed protocol design (e.g., Signal X3DH + Double Ratchet / MLS) with multi-device history migration and recovery strategy.
- **Hardening applied in `UPG-01`:**
  1. `mobile/lib/e2ee/index.ts`: Clear `memo.privateKeys`, `memo.conversations`, and `memo.texts` inside `stop()` so decrypted plaintexts and private keys do not linger in JS heap after sign-out.
  2. `mobile/lib/store.ts`: On web `401` (`clearSessionLocal`), clear web `localStorage` keys if `useEncryption.getState().codeSaved` is true.
  3. `backend/encryptionKeys.js`: Expose `backup_hash` (SHA-256 hex) in `GET /api/keys/me` and enforce optional `previous_backup_hash` optimistic concurrency check on `PUT /api/keys/me` (`409 key_conflict` if stale).
  4. `mobile/vercel.json`: Add Content-Security-Policy header to harden the web origin hosting `localStorage`.
- **Release Gate:** Independent specialist cryptographic & security review remains mandatory prior to broad production launch.

### 1.6 Admin Security Hardening
1. **Step-up TOTP on Sensitive Actions (`backend/admin/session.js`, `backend/admin/routes.js`):**
   - `POST /api/admin/reports/:id/ban`, `POST /api/admin/reports/:id/reinstate`, and `POST /api/admin/sessions/revoke-all` require a fresh 6-digit `code` verified atomically via `verifyStepUpTotp(q, staffId, code)` (single-use `totp_last_step < step` lock, returning `403 step_up_required` on missing/invalid/replayed code).
2. **Staff Session Revocation (`POST /api/admin/sessions/revoke-all`):**
   - Any authenticated staff member can revoke all their own sessions (requires step-up TOTP); `admin` role can additionally revoke all active sessions for a specified `staff_id`. Logs `sessions_revoked` to `audit_events`.
3. **Audit Event Visibility (`GET /api/admin/audit-events`):**
   - Restricted to `admin` role (`requireStaff`, `requireAdmin`); paginated (`limit <= 100`, `offset >= 0`), filterable by `action` and `target_id`, `Cache-Control: no-store`.
4. **Report Evidence & Session Hygiene:**
   - Clear expired/revoked `dateza_staff` cookie on `401`.
   - In `backend/admin/reports.js:viewPhoto()`, verify photo row exists before recording `photo_viewed`, and send `X-Content-Type-Options: nosniff` + `Content-Disposition: inline`.
5. **Admin SPA (`admin/src/`):**
   - 30s `AbortController` timeout in `admin/src/api.ts`; step-up TOTP input + explicit danger confirmation on `ban`/`reinstate` in `AccountForm.tsx`; `Audit Log` tab and `Revoke all sessions` control in `App.tsx`.

---

## 2. Database Migration & Recovery Strategy (`021_security_and_account_lifecycle.sql`)

- **Strictly additive DDL** (passes `dbSafety.classifyMigration` as non-destructive):
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMPTZ;`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deletion_scheduled_for TIMESTAMPTZ;`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS privacy_settings JSONB NOT NULL DEFAULT '{"show_online_status":true,"show_city":true,"discoverable":true,"read_receipts":true}'::jsonb;`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS identity_verification_status VARCHAR(32) NOT NULL DEFAULT 'unverified';`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS age_assurance_status VARCHAR(32) NOT NULL DEFAULT 'self_declared';`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS identity_verified_at TIMESTAMPTZ;`
  - `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS age_assured_at TIMESTAMPTZ;`
  - Additive `CHECK` constraints for `identity_verification_status` & `age_assurance_status`.
  - New tables: `verification_attempts`, `account_lifecycle_events` + targeted indexes (`idx_profiles_deactivated`, `idx_profiles_deletion_scheduled`, `idx_verification_attempts_user`, `idx_account_lifecycle_user`, `idx_audit_events_target`).
- **Rollback / Forward-Recovery Strategy:**
  - Every new column has a safe default or is nullable, so rolling back application code to `e2ec9ac` continues operating cleanly with zero schema rollback required.
  - Because `deactivated_at` is orthogonal to `profiles.status`, moderation statuses (`active`, `suspended`, `banned`) remain untouched and compatible with older builds.
