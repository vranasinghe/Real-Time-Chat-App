# UPG-00 — Baseline Audit & Implementation Preparation

- **Phase:** `UPG-00`
- **Date:** 2026-12-28
- **Verdict:** **PARTIAL (Audit Complete; Minor Local Environment & Working-Tree Caveats Recorded)**
- **Scope Guard:** Read-only code audit + local isolated test verification + creation of `docs/upgrade/` documentation only. Zero application source files modified; zero historical reports overwritten; zero production databases touched.

---

## 1. Repository & Git Baseline Reconciliation

| Property | Verified Value |
| --- | --- |
| **Repository** | `https://github.com/vranasinghe/Real-Time-Chat-App.git` |
| **Reference Baseline Commit** | `e2ec9ac69313e2fcf65e54f160e27bc6d5843073` (`origin/main` — `Merge pull request #16 from vranasinghe/fix/web-app-address`, passed GitHub Actions CI run #49) |
| **Current Checked-Out Branch** | `fix/web-app-address` |
| **Current `HEAD`** | `c102cf2586a06f323c016e76d2fdeddaac969d9a` (`Use the current web app address`) |
| **Relationship to Baseline** | `git merge-base HEAD e2ec9ac...` = `c102cf2...` — `origin/main` (`e2ec9ac`) is the direct PR #16 merge commit of current `HEAD` with no diverging commits. |
| **Active Git Worktrees (untouched)** | `feature/ai-writing-help`, `feature/notifications`, `feature/suspension-notice`, `showcase-gallery-updates` |
| **Migration High-Water Mark** | `020_admin.sql` (`001`–`003`, `006`–`020` applied; `004` & `005` retired and archived). Next available migration ID: **`021_...`**. |
| **Repository Rules** | `AGENTS.md` mandates consulting `https://docs.expo.dev/versions/v54.0.0/` before writing any Expo code. |

### 1.1 Working Tree Delta Observed Prior to UPG-00

The working tree on `fix/web-app-address` already contained uncommitted local changes before `UPG-00` began. Per Section 4.2 (*"Do not overwrite unrelated work"*), these files were preserved untouched and are recorded transparently here because local test runs executed against this working tree:

- **Modified (15 files):**
  - Backend: `backend/data/showcase-profiles.json`, `backend/swipes.js`, `backend/test/integration.test.js`
  - Docs: `docs/implementation/API_REFERENCE.md`
  - Mobile: `mobile/app/(tabs)/_layout.tsx`, `mobile/app/(tabs)/index.tsx`, `mobile/app/(tabs)/profile.tsx`, `mobile/app/_layout.tsx`, `mobile/app/notifications.tsx`, `mobile/app/profile/help-center.tsx`, `mobile/assets/profiles/catalog.json`, `mobile/components/BottomTabBar.tsx`, `mobile/lib/showcaseProfiles.ts`, `mobile/lib/store.ts`, `mobile/package.json`
- **Untracked (15 files):**
  - Debug/Legacy artifacts: `backend/_inspect.js`, `mobile/lib/supabase.ts`
  - Male profile assets (backend + mobile): `elias-tennis.png`, `felix-bookstore.png`, `luca-beach.png`, `rohan-cafe.png`
  - Local notification WIP: `mobile/app/profile/notifications.tsx`, `mobile/components/NotificationBanner.tsx`, `mobile/lib/notificationState.ts`, `mobile/lib/notificationStore.ts`, `mobile/test/notificationState.test.mjs`

> **Action required before `UPG-01`:** Reconcile the dirty working tree (either commit/stash to a dedicated branch or branch `upgrade/01-security-privacy` cleanly from `origin/main` `e2ec9ac`), and remove untracked `mobile/lib/supabase.ts` (which breaks clean-install `tsc --noEmit`) and `backend/_inspect.js`.

---

## 2. Environment & Toolchain Versions

| Component | Declared / Required | Local Machine Verified | Notes |
| --- | --- | --- | --- |
| **Node.js** | `22` (`.nvmrc`, `package.json` `>=22 <23`, `render.yaml`) | `v24.16.0` (`C:\Program Files\nodejs\node.exe`) | **Version mismatch:** Node 22 is not installed locally (no `nvm`/`fnm`/`volta`). CI enforces Node 22 via `.nvmrc`. |
| **npm** | Bundled with Node 22 | `11.13.0` | Lockfiles present in `backend/`, `mobile/`, and `admin/`. |
| **PostgreSQL** | PG 16 in CI (`ci-cd.yml`); Neon PG 18.7 in prod | PostgreSQL `18.0.2.0` (`C:\Program Files\PostgreSQL\18\bin`) | Throwaway isolated cluster on `127.0.0.1:54329` via `backend/scripts/test-db.js`. |
| **Expo / React Native** | `expo ~54.0.35`, `react 19.1.0`, `react-native 0.81.5`, `expo-router ~6.0.24` | Installed in `mobile/node_modules` | Notice from Expo CLI: expected patch versions `expo ~54.0.37`, `expo-asset ~12.0.14`, `expo-constants ~18.0.14`, `expo-file-system ~19.0.24`. |
| **Backend** | `express ^4.19.2`, `socket.io ^4.7.5`, `pg ^8.11.5`, `jsonwebtoken ^9.0.2`, `bcryptjs ^2.4.3`, `helmet ^7.1.0` | Installed in `backend/node_modules` | — |
| **Admin** | `react ^19.3.1`, `vite ^8.4.6`, `typescript ^7.1.2` | Installed in `admin/node_modules` | Diverges in React/TS major versions from `mobile/`. |

---

## 3. GitHub Actions CI Evidence

Inspected `.github/workflows/ci-cd.yml` (141 lines, triggers on `push`/`pull_request` to `main`, Node version from `.nvmrc` = `22`):

| CI Job | Commands Executed | Notes / Gaps |
| --- | --- | --- |
| `backend-validation` | `npm ci`, `node --check index.js`, `npm test` | Only syntax-checks `index.js` (not other modules); no backend linter. |
| `backend-integration` | Postgres 16 service container, `npm ci`, `npm run test:integration` | Runs `test/integration.test.js` + `test/admin.integration.test.js` against throwaway container. |
| `mobile-validation` | `npm ci`, `npm test`, `npm run typecheck`, `npm run lint -- --max-warnings 0`, `npm run export:web` | Uses placeholder `EXPO_PUBLIC_BACKEND_URL: https://api.example.com`. |
| `admin-validation` | `npm ci`, `npm run build` | Typechecks + Vite bundle; no admin UI unit/E2E tests. |
| `dependency-audit` | `npm run --silent audit:report` | `continue-on-error: true` (informational only); omits `admin/`. |
| *(Missing from CI)* | `npm run test:e2e` (`chat.e2e.js`, `images.e2e.js`) | Not executed in GitHub Actions; local-only. |

Baseline commit `e2ec9ac69313e2fcf65e54f160e27bc6d5843073` is recorded as passing GitHub Actions CI run #49.

---

## 4. Baseline Verification Results (Executed 2026-12-28)

All tests ran strictly against isolated local processes and a throwaway PostgreSQL 18 cluster (`127.0.0.1:54329`, created in OS temp dir and stopped immediately afterward). `backend/.env` was never used for tests; production data was never touched.

| # | Check / Command | Exit Code | Result | Duration | Exact Counts / Evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | `npm ci --prefix backend / mobile / admin` | N/A | **NOT RE-RUN (BLOCKED IN SANDBOX)** | — | Pre-installed `node_modules` exist from lockfiles (`package-lock.json` present in all 3 packages). Skipped destructive `npm ci` reinstall to avoid wiping local `node_modules` or mutating workspace during read-only audit; **note** clean `npm ci` in `mobile` will expose `mobile/lib/supabase.ts` missing `@supabase/supabase-js` (see `RISK-06`). |
| 2 | `npm run test:backend` | `0` | **PASS** | `2.93s` | **89 / 89** unit tests passed across 11 suites (`session`, `units`, `showcase`, `dbSafety`, `demoConfig`, `demoSession`, `age`, `eligibility`, `oauth`, `messageEnvelope`, `admin`). |
| 3 | `npm run test:integration` | `0` | **PASS** | `1m 40s` (`78.7s` suite) | **97 / 97** integration tests passed across `integration.test.js` + `admin.integration.test.js`. All 18 active migrations (`001`–`003`, `006`–`020`) applied cleanly to throwaway PG 18. |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | `0.85s` | **19 / 19** unit tests passed (`e2ee.test.mjs`: 9, `e2ee-account.test.mjs`: 7, `notificationState.test.mjs`: 3). |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS (with caveat)** | `13s` | `tsc --noEmit` returned 0 errors locally, but relies on leftover `node_modules/@supabase/supabase-js` for untracked `mobile/lib/supabase.ts` (`RISK-06`). |
| 6 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS (scope caveat)** | `13s` | `expo lint --max-warnings 0` passed with 0 errors/0 warnings. *(Note: without `EXPO_NO_TELEMETRY=1` inside sandbox, `@expo/cli` fails with `EPERM` writing `C:\Users\LENOVO\.expo\state.json`.)* |
| 6b | Direct `eslint . --max-warnings 0` in `mobile/` | `1` | **FAIL (scope gap found)** | `22s` | **3 errors, 3 warnings** missed by `expo lint`: `mobile/test/e2ee.test.mjs:34,42,45` (`'Buffer' is not defined`), `mobile/lib/demoData.ts:25` (unused `p`), `mobile/lib/privatePhotos.ts:63` (`react-hooks/exhaustive-deps`), `mobile/lib/store.ts:21` (`import/first`). |
| 7 | `npm --prefix admin run build` | `0` | **PASS** | `0.36s` | `tsc --noEmit && vite build` succeeded (22 modules; `index.js` 231.46 kB / 72.66 kB gzip, `index.css` 4.78 kB). |
| 8 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `57s` | Exported 49 static routes into `mobile/dist` (`entry.js` 4.61 MB, `web.css` 22.3 kB, 3,233 web modules). |
| 9 | `npm run test:e2e` | `0` | **PASS** | `23s` | **18 / 18** E2E checks passed against isolated PG 18 + ephemeral backend port (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8). |
| 10 | `npm run audit:report` (with network) | `0` | **PASS (findings present)** | `19s` | `backend`: 5 total / 4 prod (0 crit, 3 high, 1 mod). `mobile`: **45 total / 40 prod (2 crit, 21 high, 17 mod)**. |
| 10b | `npm --prefix admin audit` (with network) | `0` | **PASS** | `2s` | `admin`: **0 vulnerabilities** (`audit-report.js` currently omits `admin/`). |

### 4.1 Dependency Vulnerability Baseline (`2026-12-28`)

| Package | Scope | Critical | High | Moderate | Low | Info | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `backend` | all | 0 | 4 | 1 | 0 | 0 | **5** |
| `backend` | production (`--omit=dev`) | 0 | 3 | 1 | 0 | 0 | **4** |
| `mobile` | all | 2 | 21 | 22 | 0 | 0 | **45** |
| `mobile` | production (`--omit=dev`) | 2 | 21 | 17 | 0 | 0 | **40** |
| `admin` | all (run separately) | 0 | 0 | 0 | 0 | 0 | **0** |

---

## 5. Key Discrepancies Between Docs/README and Actual Repository

1. **Migration ledger stale:** `docs/implementation/DATABASE_MIGRATIONS.md` & `IMPLEMENTATION_PLAN.md` still document migrations only up to `007` in their main tables and reserve `008`–`013` for future features, while `backend/migrations/` already runs through `020_admin.sql`.
2. **Demo login in production:** Older docs (`SECURITY_CHECKLIST.md`, `backend/.env.example:18-21`) state `DEMO_LOGIN_ENABLED` is disabled in production unless `DEMO_ENVIRONMENT=isolated`, but `render.yaml:38-40` sets `DEMO_LOGIN_ENABLED="true"` and `backend/config.js:33-39` allows it directly in production.
3. **Production email verification fail-closed claim:** `PHASE_01_COMPLETION_REPORT.md` & `SECURITY_CHECKLIST.md` state production refuses to boot without `RESEND_API_KEY`/`MAIL_FROM`, whereas `backend/config.js:41-50` & `render.yaml:43-44` now boot with `requireEmailVerification = false` unless `REQUIRE_EMAIL_VERIFICATION=true` is explicitly set.
4. **Safety, discovery filters, E2EE, and admin panel undocumented in tracker:** `IMPLEMENTATION_TRACKER.md` and `SECURITY_CHECKLIST.md:91` still list blocking/reporting/unmatch/admin as not started, even though migrations `014`–`020`, `backend/admin/`, and `admin/` are implemented and tested.
5. **`README.md` omissions:** Does not mention `admin/` or E2EE; links to `https://real-time-chat-app-tau-six.vercel.app/` in `README.md:7` while `render.yaml:37` sets `CORS_ORIGIN` to `https://real-time-chat-app-mobile-nu.vercel.app` (mismatch between README demo link and Render CORS allowlist).
6. **Legacy/debug files present untracked:** `backend/_inspect.js` and `mobile/lib/supabase.ts` exist untracked in the working tree despite historical docs marking them deleted/archived.
7. **iOS encryption export flag:** `mobile/app.json:14` still sets `"ITSAppUsesNonExemptEncryption": false` after E2EE (`@noble/*`) was added (`SECURITY_CHECKLIST.md:83` flagged this for review).

---

## 6. Acceptance Gate Assessment (`UPG-00`)

| Gate Criterion | Status | Evidence |
| --- | --- | --- |
| Baseline commit recorded | **PASS** | `e2ec9ac69313e2fcf65e54f160e27bc6d5843073` (`origin/main`) and local `HEAD` `c102cf2586a06f323c016e76d2fdeddaac969d9a` + dirty tree documented in §1. |
| Current CI evidence recorded | **PASS** | `.github/workflows/ci-cd.yml` (5 jobs) + CI run #49 reference recorded in §3. |
| Existing test suites identified & executed where possible | **PASS (with local caveats)** | Backend unit (89/89), backend integration (97/97), mobile unit (19/19), mobile typecheck (0 err), `expo lint` (0 err/0 warn), admin build (pass), web export (49 routes), E2E (18/18), and `audit:report` all executed locally. Caveats: Node `v24.16.0` locally vs Node `22` required; `npm ci` not re-run destructively. |
| Feature inventory completed | **PASS** | See `docs/upgrade/FEATURE_INVENTORY.md`. |
| Critical risks documented | **PASS** | See `docs/upgrade/RISK_REGISTER.md` (1 Critical, 8 High, 10 Medium, 6 Low). |
| No unrelated source files modified | **PASS** | Only new files under `docs/upgrade/` created during `UPG-00`. |
| No production data touched | **PASS** | All DB tests ran against throwaway local PG 18 (`127.0.0.1:54329`). |

---

## 7. Deliverables Created & Remaining Work

### Deliverables in `docs/upgrade/`
- `docs/upgrade/00_BASELINE_AUDIT.md` (this report)
- `docs/upgrade/FEATURE_INVENTORY.md`
- `docs/upgrade/ARCHITECTURE_AS_IS.md`
- `docs/upgrade/RISK_REGISTER.md`
- `docs/upgrade/UPGRADE_MASTER_PLAN.md`
- `docs/upgrade/ACCEPTANCE_CRITERIA.md`

### Remaining Work Before Starting `UPG-01`
1. Owner decision on handling pre-existing uncommitted files in working tree (`fix/web-app-address`) and authorizing creation of branch `upgrade/01-security-privacy` from `origin/main` (`e2ec9ac`).
2. Install Node 22 locally (or verify in CI) to match `.nvmrc` and Render runtime.
3. Confirm external service approvals when reaching later phases (Resend/email, Redis, S3/R2 object storage, TURN/STUN, Expo Push/FCM/APNs, optional managed AI provider).

**Stopped after `UPG-00` per Phase Execution Protocol. Awaiting owner approval for `UPG-01`.**
