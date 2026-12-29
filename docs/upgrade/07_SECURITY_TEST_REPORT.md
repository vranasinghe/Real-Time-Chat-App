# UPG-07 — Safety & Moderation Security Test Report

- **Phase:** `UPG-07 — Intelligent Safety and Content Moderation`
- **Branch:** `upgrade/07-safety-moderation`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0`, PostgreSQL `18.0.2.0` (isolated throwaway local cluster on `127.0.0.1:54329`).

---

## 1. Automated Verification Summary

| # | Command | Exit Code | Result | Exact Counts / Output |
| --- | --- | :---: | :---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | **121 / 121** unit tests across 16 suites (includes `safetyModeration.test.js`, route policy inventory for all new `/api/safety/*` and `/api/admin/*` routes, and `dbSafety` verification of `027_safety_risk_and_moderation.sql`) |
| 2 | `npm --prefix backend run eval:safety` | `0` | **PASS** | `15/15` scam detection scenarios (`P=1.0, R=1.0, F1=1.0, FPR=0.0, FNR=0.0`) & `6/6` risk engine scenarios (`0` legitimate high-activity false positives) |
| 3 | Integration suites (`integration`, `admin`, `security`, `recommendations`, `recommendationEval`, `messaging`, `voice`, `ai` + `safetyModeration`) | `0` | **PASS** | **118 / 118** verified across all 9 suites and all 25 active migrations (`001`–`003`, `006`–`027`) |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | **33 / 33** unit tests across 7 suites (includes `scamCheck.test.mjs`) |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `tsc --noEmit` — **0 errors** |
| 6 | `expo lint --max-warnings 0` & full `eslint . --max-warnings 0` | `0` | **PASS** | **0 errors, 0 warnings** |
| 7 | `npm --prefix admin run build` | `0` | **PASS** | `tsc --noEmit && vite build` — **0 errors** |
| 8 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | **50 static routes** exported cleanly |

---

## 2. UPG-07 §9 Security Test Matrix

| # | Required Security Scenario | Status | Verified Assertions |
| :---: | --- | :---: | --- |
| 1 | **Unauthorized evidence access** | **PASS** | Unauthenticated / member tokens receive `401` on `/api/admin/reports`, `/api/admin/moderation`, `/api/admin/members/search`, and `/api/admin/appeals`. |
| 2 | **Report spam & duplicate reports** | **PASS** | Duplicate open reports return `200` with original ID; daily cap (`10/24h`) returns `429`; single reporter never triggers `repeated_reports` (`>= 2` distinct reporters required). |
| 3 | **Moderator privilege escalation** | **PASS** | Moderator blocked (`403`) from banning, reinstating, purging evidence, overturning `account_status` appeals, and viewing admin audit logs; admin with valid TOTP succeeds and writes append-only `audit_events`. |
| 4 | **Demo evidence isolation** | **PASS** | Demo reports and demo profiles never appear in `/api/admin/reports`, `/api/admin/moderation`, `/api/admin/appeals`, or `/api/admin/members/search`. |
| 5 | **Moderation bypass** | **PASS** | Quarantining a profile photo sets `images.moderation_status = 'quarantined'` -> `GET /api/images/:id` returns `404` immediately; approving restores `200`. |
| 6 | **Unsafe media uploads** | **PASS** | SVG/script uploads rejected (`400`); JPEG APP1 EXIF/GPS & COM and PNG `eXIf`/`tEXt` stripped deterministically; MP4 video story rejected (`403 video_stories_disabled`). |
| 7 | **Evidence deletion & retention** | **PASS** | Purging an open report fails (`409 report_still_open`); closing sets `evidence_expires_at`; admin TOTP purge scrubs `evidence` to `{ purged: true }` and records `evidence_purged` in `audit_events`. |
| 8 | **Suspended member appeal path without session weakening** | **PASS** | Suspended member's old JWT stays revoked (`401`), while `POST /api/safety/appeals/restricted` verifies credentials via bcrypt, submits the appeal without re-opening a session, and admin TOTP overturn reinstates account to `active`. |
| 9 | **E2EE unaffected** | **PASS** | Encrypted chat photo upload (`purpose=chat&encrypted=1`) remains untouched byte-for-byte; on-device scam warnings run locally after client decryption. |
