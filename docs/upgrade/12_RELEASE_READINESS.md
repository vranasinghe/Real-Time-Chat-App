# UPG-12 — Final Release Readiness Classification (`12_RELEASE_READINESS.md`)

In accordance with `UPG-12 §8`, release readiness is evaluated **separately** across four distinct target tiers. Passing portfolio or local MVP criteria does **not** grant staging or public production sign-off.

---

## Summary Classification Table

| Release Tier | Classification | Verdict Summary |
| --- | --- | --- |
| **A. Portfolio Readiness** | **READY (PASS)** | Complete, reproducible, honestly documented full-stack + AI software engineering showcase with verifiable automated tests, live browser WebRTC proof, load test data, backup/restore evidence, and zero fabricated claims. |
| **B. Local MVP Readiness** | **READY (PASS)** | Boots locally against PostgreSQL with zero paid external credentials; supports auth, onboarding, reciprocal recommendations, E2EE chat, encrypted voice notes (web), rule-based AI assistant, scam warnings, admin moderation, notifications, Web-to-Web calling, and isolated two-device demo. |
| **C. Staging Readiness** | **CONDITIONAL / PARTIAL** | Codebase, migrations (`001`–`030`), health/readiness/metrics probes, worker separation, and deployment runbooks are ready; requires provisioning external staging secrets (Neon PG, Redis, S3/R2, Resend, optional TURN/VAPID) and running a live staging smoke test. |
| **D. Public Production Readiness** | **BLOCKED** | Mandatory security, cryptographic, device-QA, external-infrastructure, localization, and legal/retention gates remain open and MUST be completed before accepting real public user accounts. |

---

## Detailed Tier-by-Tier Evaluation

### A. Portfolio Readiness — **READY (PASS)**
- **Evidence:**
  - All `13` specification phases (`UPG-00`–`UPG-12`) executed with traceable documentation in `docs/upgrade/`.
  - `131` backend unit tests, `123` PostgreSQL integration tests, `18` core E2E checks, `9` full-journey Scenarios A–H + Demo, `38` mobile/E2EE unit tests, `15` responsive web checks, `2` live Chromium WebRTC media calls, `3` deterministic eval harnesses, staged `50`–`500` client load tests, and a real `pg_dump` -> `psql` restore drill all pass cleanly.
  - Real high-DPI (`@2x`) screenshots captured from the live rendered web client (`docs/upgrade/screenshots/01_welcome.png`–`04_live_demo.png`).
  - Zero fabricated metrics, zero fake UI buttons, zero unverified commercial claims.

### B. Local MVP Readiness — **READY (PASS)**
- **Evidence:**
  - Lockfile-reproducible install (`npm ci` for `backend`, `mobile`, `admin`).
  - Fail-closed optional external integrations (`TRANSCRIPTION_PROVIDER=disabled`, `AI_PROVIDER=rule_based`, `EXPO_PUSH_ENABLED=false`, `OBJECT_STORAGE_DRIVER=postgres`) ensure the full core application runs locally with PostgreSQL only.
  - Standalone background worker (`npm --prefix backend run worker`) and admin dashboard (`npm --prefix admin run dev`) operate cleanly alongside the API and Expo Web client.

### C. Staging Readiness — **CONDITIONAL / PARTIAL**
- **Ready Now:**
  - `render.yaml` and `mobile/vercel.json` deployment blueprints; `/healthz`, `/readyz`, and Bearer-protected `/metrics`.
  - Complete environment variable template (`backend/.env.example`) and staged migration/rollback procedures (`12_DEPLOYMENT_RUNBOOK.md`).
  - Zero critical production dependency advisories (`node scripts/audit-report.js --fail-on=critical` passes).
- **Required Before Staging Sign-Off (Owner Action):**
  1. Provision staging Neon PostgreSQL (`?sslmode=require`), staging Redis (`REDIS_URL`), and private S3/R2 bucket (`OBJECT_STORAGE_DRIVER=s3`).
  2. Configure staging `RESEND_API_KEY`, `MAIL_FROM`, `ADMIN_ORIGIN`, `ADMIN_TOTP_KEY`, and `METRICS_TOKEN`.
  3. Deploy separate `dateza-worker` process running `node worker.js`.
  4. Execute `scripts/migrate-media-to-storage.js` dry-run & verification if migrating legacy BYTEA media.
  5. Verify CI workflow passes on the exact pushed release commit.

### D. Public Production Readiness — **BLOCKED**
Public launch is **explicitly BLOCKED** until every mandatory gate below is satisfied and signed off by the owner:

| Blocker ID | Mandatory Public Production Gate | Current State | Required Resolution |
| --- | --- | --- | --- |
| **PROD-01** | **Independent Cryptographic & Security Audit** | **BLOCKED** | Engage external security specialists to review `mobile/lib/e2ee/`, `voiceCrypto.ts`, `backend/session.js`, `calls/`, and `admin/`; address Double Ratchet forward-secrecy roadmap. |
| **PROD-02** | **Physical Android & iOS Device QA** | **BLOCKED** | Build native EAS dev-builds and test SecureStore auth, E2EE recovery, voice recording, background push, and native WebRTC on physical Android and iOS devices. |
| **PROD-03** | **Cross-Browser Matrix (Firefox & Safari)** | **BLOCKED** | Verify responsive UI, E2EE Web Crypto, WebRTC media, and Web Push on Firefox and macOS/iOS Safari. |
| **PROD-04** | **External STUN/TURN Relay Verification** | **BLOCKED** | Provision production coturn/managed TURN with `WEBRTC_TURN_SHARED_SECRET` and verify `iceTransportPolicy: 'relay'` traversal across symmetric NATs. |
| **PROD-05** | **Push Notification Credentials & Delivery** | **BLOCKED** | Provision EAS/FCM/APNs credentials and RFC 8291 VAPID web-push sender; verify foreground, background, and stale-token revocation on live devices. |
| **PROD-06** | **Legal, Privacy & Statutory Data Retention Sign-Off** | **BLOCKED** | Obtain legal review of Privacy Policy, Terms, GDPR/local deletion timelines, moderation evidence retention, and adult age-assurance compliance (vs. self-declared DOB). |
| **PROD-07** | **Sinhala & Tamil Native-Speaker AI/Safety Evaluation** | **BLOCKED** | Conduct native-speaker review before removing experimental labels on `si`/`ta` translation, transcription, or multilingual scam heuristics. |
| **PROD-08** | **Multi-Instance Rate Limiting & Edge WAF** | **BLOCKED** | Move Express rate-limit state to Redis or fronting WAF/CDN before running 2+ public API replicas, and tune PostgreSQL pool / PgBouncer above `PG_POOL_MAX=20`. |
| **PROD-09** | **Public UGC CSAM / Malware Scanning** | **BLOCKED** | Integrate automated malware & CSAM hash-matching on public uploads (profiles/stories/reported evidence) without weakening private E2EE chat. |
