# UPG-11 — End-to-End Journeys & Full Regression Test Report

- **Phase:** `UPG-11` (Cross-Platform QA and UX Optimization)
- **Branch:** `upgrade/11-cross-platform-qa`
- **Runtime:** Node.js `v24.16.0`, isolated throwaway local PostgreSQL 18 clusters (zero production records touched), live Chromium headless browser.

---

## 1. UPG-11 §6 & §7 End-to-End Journeys (`node backend/scripts/run-upg11-e2e.js`)

Executed against a live local Dateza Express + Socket.IO + Admin API server using the exact client TypeScript E2EE crypto core (`mobile/lib/e2ee/core.ts`): **9 / 9 PASS (`23s`, exit `0`)**.

| Scenario | Journey Verified | Result |
| --- | --- | :---: |
| **Scenario A** | Register two eligible users (`Alice`, `Bob`), complete profiles, discover each other via `/api/profiles/discovery` (verifying `compatibility_score` and zero `birthdate` leak), create a mutual match, exchange X25519+ChaCha20-Poly1305 E2EE messages, confirm server stores ciphertext only, and decrypt on recipient. | **PASS** |
| **Scenario B** | Encrypt voice note bytes with `sealVoice`, upload to `/api/voice`, retrieve ciphertext on Bob's account, and decrypt byte-for-byte with `openVoice`. | **PASS** |
| **Scenario C** | Generate 3 grounded conversation starters via `POST /api/ai/starters`; confirm `POST /api/ai/translate` rejects `consent_confirmed: false` (`400`) and translates Singlish (`kohomada`) cleanly with `consent_confirmed: true` without mutating original messages. | **PASS** |
| **Scenario D** | Place and receive a real call (`POST /api/calls` -> `call:invite` -> `call:accept` -> `call:offer`/`call:answer` -> `CONNECTED` -> `ENDED`), complemented by live 2-peer Chromium DTLS-SRTP audio & video media verification (`UPG-09`). | **PASS** |
| **Scenario E** | Block Bob (`POST /api/safety/blocks`) and verify subsequent chat (`403`), encrypted voice upload (`403`), and call initiation (`404`) are all immediately denied. | **PASS** |
| **Scenario F** | Report encrypted message with single-message key (`POST /api/safety/reports`), authenticate staff admin via password + TOTP (`/api/admin/login`), inspect decrypted reported message in `/api/admin/reports/:id`, execute authorized suspension (`POST /api/admin/reports/:id/suspend`), and verify suspended member's token immediately receives `401`. | **PASS** |
| **Scenario G** | Export member JSON archive (`GET /api/account/export`), submit password-confirmed deletion request (`POST /api/account/delete-request` -> `pending_deletion`, old token `401`), and verify `POST /api/auth/logout-all` immediately revokes tokens (`401`). | **PASS** |
| **Scenario H** | Fetch encrypted backup from `/api/keys/me` on Device 2, confirm wrong recovery code throws, recover exact X25519 private key with valid recovery code (`openBackup`), and decrypt Device 1's historical message. | **PASS** |
| **Demo Isolation (§7)** | Start isolated live demo room (`POST /api/auth/demo`, `is_demo: true`), confirm demo discovery never surfaces real members (`Alice`/`Bob`) and real recommendations/admin remain isolated. | **PASS** |

---

## 2. Full Monorepo Regression Suite (§8)

| Command | Scope | Result | Counts | Duration | Exit Code |
| --- | --- | :---: | --- | ---: | :---: |
| `npm run test:backend` | 19 backend unit suites (auth, E2EE, eligibility, dbSafety, recommendations, voice, AI, safety, notifications, calls, scalability) | **PASS** | **131 / 131** | `2.59s` | `0` |
| `npm run test:integration` | 12 PostgreSQL integration suites + all 28 active migrations (`001`–`003`, `006`–`030`) | **PASS** | **123 / 123** | `2m37s` | `0` |
| `npm run test:e2e` | Local chat & images E2E regression suite | **PASS** | **18 / 18** (`10` chat + `8` images) | `24s` | `0` |
| `node backend/scripts/run-upg11-e2e.js` | Automated UPG-11 Scenarios A–H + Demo Isolation | **PASS** | **9 / 9** | `23s` | `0` |
| `python backend/scripts/verify-responsive-web.py` | Multi-viewport responsive & keyboard Chrome audit (`375×812`, `768×1024`, `1440×900`) | **PASS (Chrome) / BLOCKED (Edge Sandbox)** | **15 / 15 Chrome checks** (`0` overflow, `0` JS errors) | `24s` | `0` |
| `npm --prefix mobile test` | 9 mobile unit suites (E2EE core/account, outbox, voice, AI, scam, notification links/state, WebRTC helpers) | **PASS** | **38 / 38** | `0.92s` | `0` |
| `npm --prefix mobile run typecheck` | TypeScript strict typecheck (`tsc --noEmit`) | **PASS** | `0` errors | `16s` (with mobile test) | `0` |
| `.\node_modules\.bin\eslint.cmd . --max-warnings 0` (in `mobile/`) | Full ESLint check across mobile workspace | **PASS** | `0` errors, `0` warnings | `39s` | `0` |
| `npm --prefix admin run build` | Admin Vite + TypeScript production build | **PASS** | `0` errors | `210ms` | `0` |
| `npm run build:web` | Expo SDK 54 static web export (`mobile/dist`) | **PASS** | `50` static routes | `1m10s` | `0` |
