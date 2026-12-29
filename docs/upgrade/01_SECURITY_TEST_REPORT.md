# UPG-01 — Security & Privacy Test Report

- **Phase:** `UPG-01`
- **Branch:** `upgrade/01-security-privacy`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0` (CI enforces Node `22` via `.nvmrc`), npm `11.13.0`, PostgreSQL `18.0.2.0` (throwaway isolated local cluster on `127.0.0.1:54329`). Production databases were never touched.

---

## 1. Automated Test & Build Execution Summary

| # | Command | Exit Code | Result | Duration | Exact Counts |
| --- | --- | :---: | --- | ---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | `2.55s` | **90 / 90** unit tests (11 suites) |
| 2 | `npm run test:integration` | `0` | **PASS** | `1m 26s` (`69.4s` suite) | **107 / 107** integration tests (`integration.test.js`, `admin.integration.test.js`, `security.integration.test.js`; 19 active migrations `001`–`003`, `006`–`021` applied cleanly) |
| 3 | `npm run test:e2e` | `0` | **PASS** | `22s` | **18 / 18** E2E checks (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8) |
| 4 | `npm --prefix mobile test` | `0` | **PASS** | `0.66s` | **20 / 20** unit tests (`e2ee.test.mjs`: 10, `e2ee-account.test.mjs`: 7, `notificationState.test.mjs`: 3) |
| 5 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `11s` | `tsc --noEmit` — **0 errors** (with untracked `mobile/lib/supabase.ts` removed) |
| 6 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS** | `17s` | `expo lint` — **0 errors, 0 warnings** |
| 7 | `eslint . --max-warnings 0` (in `mobile/`) | `0` | **PASS** | `20s` | Full-repo ESLint including `mobile/lib/` and `mobile/test/` — **0 errors, 0 warnings** (fixed all 6 pre-existing issues) |
| 8 | `npm --prefix admin run build` | `0` | **PASS** | `0.35s` | `tsc --noEmit && vite build` — **0 errors** (22 modules, 234.2 kB JS) |
| 9 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `53s` | **50 static routes** exported cleanly (including `/profile/privacy-account`) |
| 10 | `npm run audit:report` | `0` | **PASS** | `13s` | `backend`: **0**, `admin`: **0**, `mobile`: **0 critical / 8 high / 11 moderate (19 total)** |

---

## 2. Security Test Coverage Matrix (UPG-01 §5 & §8)

| Required Test Category | Test File(s) | Verified Assertions |
| --- | --- | --- |
| **Unauthorized access tests** | `backend/test/session.test.js`, `backend/test/eligibility.test.js`, `backend/test/security.integration.test.js` | Missing/forged/expired tokens rejected (`401`); socket tickets rejected on REST; CSRF checked on cookie writes; all 11 `/api/account/*` routes return `401` without auth; route protection inventory mechanically asserts every route mounted in `index.js`. |
| **Cross-account data disclosure tests** | `backend/test/units.test.js`, `backend/test/integration.test.js`, `backend/test/security.integration.test.js` | Verified `GET /api/profiles/discovery`, `GET /api/profiles/likes-you`, `POST /api/swipes`, `GET /api/matches`, and `POST /api/matches/quick` return computed `age` and NEVER disclose `birthdate`, `email`, `password`, `token_version`, `lat`, `lng`, `privacy_settings`, `status`, `is_demo`, or `email_verified_at`. Verified `discoverable=false`, `show_city=false`, `show_online_status=false`, and `read_receipts=false` are enforced server-side. |
| **Socket revocation tests** | `backend/test/security.integration.test.js`, `backend/test/admin.integration.test.js` | Verified active live Socket.IO connections receive `"io server disconnect"` and drop to 0 sockets on `POST /api/auth/logout-all`, `POST /api/auth/change-password`, `POST /api/account/deactivate`, `POST /api/account/delete-request`, and staff `suspend`. |
| **Account deletion & lifecycle tests** | `backend/test/security.integration.test.js`, `backend/test/units.test.js` | Verified deactivation hides member & blocks dating (`403`) until reactivation; password required for `delete-request` (`403` on wrong password); cancellation works during grace window; `purgeExpiredDeletions()` scrubs PII, marks `status='deleted'`, and deletes owned profile `images` (`404`); data export strips secrets & other members' PII; policy re-acceptance blocks dating (`403 policy_reacceptance_required`) until current versions accepted. |
| **Rate limiting & capacity tests** | `backend/test/security.integration.test.js`, `backend/test/eligibility.test.js`, `backend/test/admin.integration.test.js` | Verified `GET /api/account/export` enforces `429`; `POST /api/auth/demo` enforces global `DEMO_MAX_ACTIVE_ROOMS` cap (`503 demo_capacity_reached`); registration & admin login rate limiters verified. |
| **Encryption & downgrade tests** | `mobile/test/e2ee.test.mjs`, `mobile/test/e2ee-account.test.mjs`, `backend/test/messageEnvelope.test.js`, `backend/test/integration.test.js`, `backend/test/security.integration.test.js` | All 9 required scenarios verified: (1) incorrect key, (2) tampered ciphertext byte-by-byte, (3) wrong sender AAD, (4) wrong recipient key, (5) cross-conversation replay (`match_id` mismatch), (6) key rotation, (7) recovery on new device, (8) lost recovery code reset, (9) concurrent device setup + stale `previous_backup_hash` (`409 key_conflict`) + plaintext downgrade refusal (`400 encryption_required`). |
| **Demo isolation regression tests** | `backend/test/demoSession.test.js`, `backend/test/demoConfig.test.js`, `backend/test/security.integration.test.js` | Verified demo accounts cannot mutate profiles via `PATCH /api/onboarding/:step`, `POST /api/onboarding/complete`, `PATCH /api/account/privacy`, or `GET /api/account/export` (`403`); room cap enforced; preloaded sample photo avoids transactional `fs.readFileSync`. |
| **Admin authorization & step-up tests** | `backend/test/admin.test.js`, `backend/test/admin.integration.test.js` | Verified moderator blocked from `ban`, `reinstate`, `GET /api/admin/audit-events`, and revoking another staff member's sessions (`403 admin_only`); `ban`, `reinstate`, and `sessions/revoke-all` enforce fresh single-use step-up TOTP (`403 step_up_required` on missing/reused/replayed code + `step_up_failed` audit event); revoked `dateza_staff` cookie cleared on `401`. |

---

## 3. Dependency Vulnerability Remediation & Reachability Assessment

### Before vs. After Non-Breaking Remediation (`npm audit fix` — NO `--force`)

| Package | Scope | Before (`UPG-00`) | After (`UPG-01`) | Delta |
| --- | --- | --- | --- | --- |
| `backend` | all | 5 (0 crit, 4 high, 1 mod) | **0 (0 crit, 0 high, 0 mod)** | **-5 (100% resolved)** |
| `backend` | production | 4 (0 crit, 3 high, 1 mod) | **0 (0 crit, 0 high, 0 mod)** | **-4 (100% resolved)** |
| `admin` | all / prod | 0 | **0 (0 crit, 0 high, 0 mod)** | Maintained at 0 |
| `mobile` | all | 45 (2 crit, 21 high, 22 mod) | **19 (0 crit, 8 high, 11 mod)** | **-26 (100% criticals & 62% highs resolved)** |
| `mobile` | production | 40 (2 crit, 21 high, 17 mod) | **19 (0 crit, 8 high, 11 mod)** | **-21 (Expo SDK 54 compatibility preserved)** |

### Reachability Assessment of Remaining 8 High Advisories in `mobile`
None of the remaining 8 high advisories in `mobile` can be resolved without a breaking major upgrade (`expo@52` downgrade or `expo-router@58` mismatching Expo SDK 54) or upstream package release:
1. **`tar <=8.0.1` (high):** Build/CLI tooling transitive dependency (`@expo/cli` / `cacache`) — **not bundled into client runtime** (not reachable by app users).
2. **`image-size 0.6.3-2.0.2` (high):** Used by Expo CLI asset build pipeline — **not reachable at runtime** from untrusted user uploads (server validates uploads with custom magic-byte parser in `backend/images.js`).
3. **`decode-uri-component <=0.5.0` via `query-string` -> `expo-router` (high):** ReDoS on malformed percent-encoded query strings; mitigated on client by Expo Router URL routing and no server-side untrusted execution. Remediation requires upstream Expo SDK / `expo-router` update.
4. **`domutils <=4.0.2` via `css-select` -> `react-native-svg` -> `lucide-react-native` (high):** Only parses static developer-authored SVG icon trees — **never parses untrusted user HTML/SVG** (low practical exploitability). No upstream fix available yet.
5. **`postcss` via `@expo/metro-config` (high):** Build-time CSS bundler only — **not present in runtime bundle**.

---

## 4. Items Marked `BLOCKED` (Unverified External Dependencies)

| Area | Status | Reason / Evidence |
| --- | :---: | --- |
| External Identity / Age Assurance Provider | **BLOCKED** | No approved third-party provider contract, credentials, or finalized document retention policy. Extensible `VerificationProvider` interface implemented and fails closed (`503`). |
| Live Email Verification & Password Reset Delivery | **BLOCKED** | `RESEND_API_KEY` and `MAIL_FROM` are not configured in test/local environment; SMTP/Resend delivery not tested live. |
| Live Google OAuth Consent Screen | **BLOCKED** | Requires production Google OAuth client credentials and browser redirect round-trip. |
| Native iOS / Android SecureStore & Hardware Verification | **BLOCKED** | No physical Android/iOS test device or EAS build credentials available in this environment. Web bundle & Node unit tests do not certify native behavior. |
| Independent Specialist Cryptographic & Security Audit | **BLOCKED (Release Gate)** | Required before production launch; forward-secrecy limitation (static X25519 keys) documented in `01_SECURITY_DESIGN.md`. |
