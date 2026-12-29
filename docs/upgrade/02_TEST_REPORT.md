# UPG-02 — Recommendation Engine Test Report

- **Phase:** `UPG-02 — Intelligent Reciprocal Recommendation Engine`
- **Branch:** `upgrade/02-smart-recommendations`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0` (CI enforces Node `22` via `.nvmrc`), npm `11.13.0`, PostgreSQL `18.0.2.0` (throwaway isolated local cluster on `127.0.0.1:54329`). Production databases were never touched.

---

## 1. Automated Test & Build Execution Summary

| # | Command | Exit Code | Result | Duration | Exact Counts / Output |
| --- | --- | :---: | :---: | ---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | `2.35s` | **98 / 98** unit tests across 12 suites (includes 8 new `recommendations.test.js` tests + `dbSafety` verification of `022_recommendation_indexes.sql`) |
| 2 | `npm run test:integration` | `0` | **PASS** | `2m 05s` (`102.9s` suite) | **109 / 109** integration tests (`integration.test.js`, `admin.integration.test.js`, `security.integration.test.js`, `recommendations.integration.test.js`; all 20 active migrations `001`–`003`, `006`–`022` applied cleanly) |
| 3 | `npm run test:e2e` | `0` | **PASS** | `30s` | **18 / 18** E2E checks (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8 — confirms existing swipe, match, real-time chat, and photo flows unchanged) |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | `0.64s` | **20 / 20** unit tests (`e2ee.test.mjs`, `e2ee-account.test.mjs`, `notificationState.test.mjs`) |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `11s` | `tsc --noEmit` — **0 errors** |
| 6 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS** | `15s` | `expo lint` — **0 errors, 0 warnings** |
| 7 | `npm --prefix admin run build` | `0` | **PASS** | `0.21s` | `tsc --noEmit && vite build` — **0 errors** (22 modules) |
| 8 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `44s` | **50 static routes** exported cleanly |
| 9 | Local PG `EXPLAIN (ANALYZE, BUFFERS)` check | `0` | **PASS** | `23s` | All 5 UPG-02 indexes verified in `pg_indexes`; filtered discovery executed in `10.082 ms` via `BitmapAnd(idx_profiles_city_lower, idx_profiles_intention)` on 5,000 local rows |

---

## 2. UPG-02 Validation Coverage Matrix (§9 Requirements)

| Required Validation Category | Test File(s) | Verified Assertions |
| --- | --- | --- |
| **Reciprocal hard constraints** | [recommendations.integration.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/recommendations.integration.test.js) | Candidate whose `looking_for` excludes viewer's gender (`recipGenderMismatch`) and candidate whose saved `user_preferences.min_age` excludes viewer's age (`recipAgeMismatch`) are strictly excluded even with 100% shared interests. |
| **Blocked profiles** | `recommendations.integration.test.js`, `integration.test.js` | Member blocked via `POST /api/safety/blocks` (`200`) is strictly excluded from discovery despite 100% shared interests. |
| **Suspended, deactivated, or ineligible profiles** | `recommendations.integration.test.js` | `status='suspended'`, `deactivated_at IS NOT NULL`, and incomplete (`profile_completed_at IS NULL`) profiles are all strictly excluded. |
| **Underage accounts** | `recommendations.integration.test.js`, `age.test.js`, `eligibility.test.js` | Account with `birthdate = '2012-01-01'` is strictly excluded from discovery. |
| **Existing matches, previous swipes & unmatches** | `recommendations.integration.test.js`, `chat.e2e.js` | Previously swiped (`pass`), currently matched (`ended_at IS NULL`), and previously unmatched (`ended_at IS NOT NULL`) profiles are strictly excluded; mutual swipe/match creation remains unchanged. |
| **Demo leakage** | `recommendations.integration.test.js`, `security.integration.test.js` | Live demo persona (`POST /api/auth/demo`) never appears in real member discovery. |
| **Missing optional data & invalid inputs** | [recommendations.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/recommendations.test.js) | Empty interest/language arrays, duplicate/whitespace/non-string values, unknown intentions/languages, and `{}` objects never throw or produce `NaN`; weights renormalize cleanly. |
| **Cold-start users** | `recommendations.test.js`, `recommendations.integration.test.js` | Sparse newly created profiles receive bounded `[0, 100]` scores (`50` neutral midpoint when zero signals) and honest fallback explanations (`"New profile matching your discovery filters"`). |
| **Score bounds & reciprocal penalty** | `recommendations.test.js` | `compatibility_score` is always an integer in `[0, 100]`; geometric mean (`~0.308`) penalizes lopsided `(0.95, 0.10)` far more strongly than arithmetic mean (`0.525`) while avoiding raw minimum's flat tie between `(0.90, 0.50)` and `(0.50, 0.50)`. |
| **Stable cursor pagination & deterministic ranking** | `recommendations.test.js`, `recommendations.integration.test.js` | Identical ordering regardless of input array order; `limit=2` cursor walk across both JS `Date` objects (with sub-second ms) and PostgreSQL rows yields zero duplicates, zero skips, and exact parity with full ranking; malformed/mismatched cursors return `400 invalid_cursor`. |
| **Recommendation explanations & zero privacy leakage** | `recommendations.test.js`, `recommendations.integration.test.js`, `units.test.js` | Reasons cite shared interests, aligned intention, shared language, or visible city; `show_city=false` suppresses city from both payload and reasons; `preferences`, `cand_pref_*`, `birthdate`, `email`, and `privacy_settings` never leak. |
| **Comparison against online-status & recency baseline** | `recommendations.test.js`, `recommendations.integration.test.js` | High-compatibility offline older account (`Top Offline Match`, `is_online=false`, `2024-05-01`) outranks medium match (`Mid Match`), which outranks a low-compatibility online brand-new account (`Low Online New`, `is_online=true`, `now()`) — reversing the old `ORDER BY is_online DESC, created_at DESC` baseline where `Low Online New` ranked #1. |

---

## 3. Defects Caught & Fixed During Integration Verification

Running the real PostgreSQL integration suite caught and resolved two issues before sign-off:

1. **Sub-second `Date` Truncation in Cursor Pagination (Real Production Bug Caught):** `node-postgres` returns `TIMESTAMPTZ` columns as JavaScript `Date` instances. Calling `Date.parse(dateObj)` coerced via `Date.prototype.toString()`, truncating milliseconds to `.000`, whereas `encodeCursor()` serialized ISO-8601 strings with milliseconds intact — causing duplicate items across page boundaries (`32` unique out of `60` returned). **Fix:** Introduced `toEpochMs()` in `backend/recommendations.js` to preserve exact `Date.getTime()` milliseconds across `scoreCandidate`, `compareRanked`, and `encodeCursor`, and added a sub-second `Date` regression test in `backend/test/recommendations.test.js`. Re-running `npm run test:integration` passed **109/109** with zero duplicates.
2. **Test Payload Field Name Mismatch:** `recommendations.integration.test.js` initially posted `{ user_id }` instead of `{ userId }` to `POST /api/safety/blocks` (`400`). Fixed payload to `{ userId }` and asserted `status === 200`, confirming blocked users are excluded.

---

## 4. Platform Verification Boundaries

- **Verified:** Backend Node.js + PostgreSQL 18 unit, integration, and E2E suites; Mobile TypeScript, Expo ESLint (`--max-warnings 0`), Mobile unit tests, Admin Vite/TS build, and Expo Web static export (`50` routes).
- **BLOCKED (Native Hardware):** Physical Android and iOS device UI verification of `SwipeDeck`, `ExploreScreen`, and `ProfileDetailsModal` is **BLOCKED** due to lack of physical mobile devices / EAS credentials in this environment. Web bundle success is explicitly **not** claimed as native Android/iOS runtime certification.
