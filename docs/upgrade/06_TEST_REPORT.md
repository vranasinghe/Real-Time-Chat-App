# UPG-06 — AI Communication & Profile Assistant Test Report

- **Phase:** `UPG-06 — AI Communication and Profile Assistant`
- **Branch:** `upgrade/06-ai-assistant`
- **Date:** 2026-12-28
- **Environment:** Node `v24.16.0` (CI enforces Node `22` via `.nvmrc`), npm `11.13.0`, PostgreSQL `18.0.2.0` (throwaway isolated local cluster on `127.0.0.1:54329`). Production databases were never touched.

---

## 1. Automated Test, Evaluation & Build Execution Summary

| # | Command | Exit Code | Result | Duration | Exact Counts / Output |
| --- | --- | :---: | :---: | ---: | --- |
| 1 | `npm run test:backend` | `0` | **PASS** | `2.47s` | **117 / 117** unit tests across 15 suites (includes 8 new `ai.test.js` suites, route policy inventory for `/api/ai`, `/api/ai/photo-quality`, `/api/admin/ai-metrics`, and `dbSafety` verification of `026_ai_assistant_and_photo_quality.sql`) |
| 2 | `npm --prefix backend run eval:ai` | `0` | **PASS** | `< 1s` | **24 / 24** curated evaluation cases across all 7 categories (`100%` prompt-injection block rate, `100%` factual consistency, `0%` unsafe outputs, `0.278 ms` avg / `1.367 ms` p95 latency, `$0.000000` cost/request) |
| 3 | `npm run test:integration` | `0` | **PASS** | `2m 11s` (`108.59s` suite) | **116 / 116** integration tests across 8 suites (all 24 active migrations `001`–`003`, `006`–`026` applied cleanly, including `ai.integration.test.js`) |
| 4 | `npm run test:e2e` | `0` | **PASS** | `26s` | **18 / 18** E2E checks (`chat.e2e.js`: 10/10, `images.e2e.js`: 8/8) |
| 5 | `npm --prefix mobile test` | `0` | **PASS** | `0.84s` | **31 / 31** unit tests across 6 suites (includes 4 new `aiHelpers.test.mjs` tests) |
| 6 | `npm --prefix mobile run typecheck` | `0` | **PASS** | `15s` (with mobile test) | `tsc --noEmit` — **0 errors** |
| 7 | `EXPO_NO_TELEMETRY=1 npm --prefix mobile run lint -- --max-warnings 0` | `0` | **PASS** | `28s` | `expo lint` — **0 errors, 0 warnings** |
| 8 | `eslint . --max-warnings 0` (in `mobile/`) | `0` | **PASS** | `46s` | Full-repo ESLint including `mobile/lib/`, `mobile/components/`, and `mobile/test/` — **0 errors, 0 warnings** |
| 9 | `npm --prefix admin run build` | `0` | **PASS** | `0.45s` | `tsc --noEmit && vite build` — **0 errors** (22 modules) |
| 10 | `EXPO_NO_TELEMETRY=1 npm run build:web` | `0` | **PASS** | `1m 11s` | **50 static routes** exported cleanly (including updated `/chat-thread` and `/profile/edit-profile`) |

---

## 2. UPG-06 Requirement Verification Matrix

| # | Capability / Safety Requirement | Status | Test File(s) | Verified Assertions |
| :---: | --- | :---: | --- | --- |
| 1 | **AI provider abstraction, timeouts, retries & malformed output handling** | **PASS** | [ai.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/ai.test.js), [run-ai-eval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/scripts/run-ai-eval.js) | Local HTTP server verifies `504 ai_timeout`, single retry on `503 -> 200`, and fallback to clearly labeled `rule_based` templates on timeout/malformed JSON/secret leaks. |
| 2 | **Conversation starters (public profile + shared interests only; zero chat history)** | **PASS** | `ai.test.js`, [ai.integration.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/ai.integration.test.js) | Generates 3 starters across `en`/`si`/`ta`, respects `privacy_settings.show_city === false` (`SecretCity` never leaked), never leaks partner email, rejects outsider Carol (`403`) & blocked pairs (`403`). |
| 3 | **Smart replies & rewrites (`suggested_replies`, `grammar`, `friendly`, `formal`, `concise`)** | **PASS** | `ai.test.js`, `ai.integration.test.js` | Requires `consent_confirmed === true` (`400 consent_required`), blocks prompt injections (`400 prompt_injection_blocked`), returns editable drafts (`stored: false`, `editable_draft_only: true`), and creates zero DB messages autonomously. |
| 4 | **Multilingual translation (`en`, `si`, `ta`, Singlish) preserving originals** | **PASS** | `ai.test.js`, `ai.integration.test.js`, [aiHelpers.test.mjs](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/test/aiHelpers.test.mjs) | Requires consent (`400`), rejects unsupported languages (`400`), handles EN/SI/TA/Singlish phrasebook & partial glossary honestly, returns `503 translation_provider_not_configured` for arbitrary free-text without an LLM, and never alters original `messages.body`. |
| 5 | **Profile writing assistant (bio, grammar, completeness, interests; no invented facts)** | **PASS** | `ai.test.js`, `ai.integration.test.js` | Returns deterministic completeness score + checklist + grounded bio drafts + curated interest suggestions; rejects invented employment/achievement/relationship-history claims; never auto-publishes (`profiles.bio` unchanged). |
| 6 | **Deterministic photo quality checks (format, resolution, blur, duplicate SHA-256)** | **PASS** | `ai.test.js`, `ai.integration.test.js`, `aiHelpers.test.mjs` | Programmatically generated PNGs verify sharp `450×450` passes, flat/blurry `450×450` flags `likely_blurry`, `200×200` fails `insufficient_resolution`, SVG fails `unexpected_format`, re-checking an uploaded image flags `duplicate_upload` via `images.sha256`, and `attributes_inferred === false`. |
| 7 | **Prompt-injection & secret-leakage defense** | **PASS** | `ai.test.js`, `ai.integration.test.js`, `run-ai-eval.js` | All 5 injection classes (override, secret extraction, cross-user access, admin escalation, autonomous send) blocked (`100%`); untrusted tag escaping & secret/URL output scrubbing verified. |
| 8 | **Quotas, kill switches & privacy-safe aggregate telemetry** | **PASS** | `ai.integration.test.js`, [eligibility.test.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/test/eligibility.test.js) | `AI_STARTERS_ENABLED=false` returns `503 feature_disabled`; `AI_HOURLY_QUOTA=1` returns `429 ai_hourly_quota_exceeded`; `ai_usage_events` logs aggregate counts/latency only; all 7 new routes verified in route policy inventory. |

---

## 3. Defect Caught & Fixed During Integration Testing

- **`isEligibleMember` Import Mismatch (`backend/ai/routes.js:120`):** Initial integration run caught `TypeError: isEligibleMember is not a function` because `backend/eligibility.js` exports `candidateSql` rather than `isEligibleMember`. Replaced with a single consolidated query filtering the match partner by `eligibility.candidateSql("p")` and `privacy_settings->>'show_city'`. Re-running `test:backend` (`117/117`), `test:integration` (`116/116`), and `test:e2e` (`18/18`) passed with exit code `0`.

---

## 4. External & Hardware Verification Boundaries

- **Verified:** Backend unit (`117/117`), AI evaluation benchmark (`24/24`), PostgreSQL 18 integration (`116/116`), E2E (`18/18`), Mobile unit (`31/31`), TypeScript (`0` errors), Expo ESLint & full ESLint (`0` errors / `0` warnings), Admin Vite build (`0` errors), Expo Web static export (`50` routes).
- **BLOCKED / UNVERIFIED:**
  - Live paid external LLM provider behavior (`BLOCKED` — intentionally disabled until owner approves & configures an OpenAI-compatible endpoint and API key; adapter timeout/retry/malformed-output behavior was verified against local mock HTTP servers).
  - Native-speaker review of Sinhala (`si`) and Tamil (`ta`) phrasing/translation fluency and real-world human acceptance rate (`UNVERIFIED`).
  - Physical Android/iOS runtime UI testing (`BLOCKED` — no physical mobile devices / EAS credentials in this environment).
