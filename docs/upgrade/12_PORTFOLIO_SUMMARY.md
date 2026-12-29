# Dateza — AI-Powered Secure Dating & Social Discovery Platform

**Portfolio Engineering Summary (`12_PORTFOLIO_SUMMARY.md`)**

> **Engineering Positioning:** Dateza is a full-stack cross-platform software engineering portfolio project and local MVP demonstrating secure real-time communication, explainable reciprocal recommendations, privacy-preserving AI integration, browser-verified WebRTC calling, durable background processing, and disciplined verification practices. It is **not** claimed to be equivalent to large-scale commercial dating platforms or independently audited for public production launch.

---

## 1. Project Summary

Dateza is a modular dating and real-time communication system composed of three cohesive applications sharing a single PostgreSQL-backed API:
- **Client (`mobile/`):** React Native + Expo SDK 54 + Expo Router 6 + TypeScript + Zustand (targeting Web, Android, and iOS; live verified on Chromium Web across mobile, tablet, and desktop viewports).
- **Backend (`backend/`):** Node.js 22 + Express 4 + Socket.IO 4 + PostgreSQL (28 sequential SQL migrations) + standalone durable worker (`worker.js`), optional zero-dependency Redis backplane, and optional S3-compatible private object storage.
- **Staff Moderation Dashboard (`admin/`):** React 19 + TypeScript + Vite with isolated staff sessions, role-based access control, TOTP step-up authentication, case assignment, and evidence access auditing.

---

## 2. Architecture Overview

```mermaid
flowchart TD
  Client["Expo Web / Native Client\n(E2EE Crypto, Offline Outbox, WebRTC)"]
  Admin["Staff Admin Dashboard\n(TOTP Step-Up, Moderation Queue)"]
  API["Express REST + Socket.IO API\n(Auth, Rec Engine, AI Adapter, Calls, Safety)"]
  Worker["Standalone Worker (node worker.js)\n(Outbox Push, Expiry Cleanup, Retention)"]
  PG[("PostgreSQL\n28 Migrations + Transactional Outbox")]
  Redis[("Optional Redis Backplane\nPub/Sub, Atomic Tickets, TTL Presence")]
  Obj[("Private Object Storage\npostgres | local_fs | S3 SigV4")]

  Client -->|Cookie+CSRF / Bearer + One-Time Socket Ticket| API
  Admin -->|Admin Session + TOTP| API
  API --> PG
  API -.-> Redis
  API --> Obj
  Worker -->|FOR UPDATE SKIP LOCKED + Advisory Locks| PG
  Worker --> Obj
```

---

## 3. Captured Application Screenshots (`@2x` Real Chrome Renders)

Captured live from the running local Dateza web build using `backend/scripts/capture-portfolio-screenshots.py` (`390×844` @ `2x` DPR):

| Welcome & Entry | Member Sign In | Account Registration | Isolated Two-Device Live Demo |
| :---: | :---: | :---: | :---: |
| ![Welcome](screenshots/01_welcome.png) | ![Sign In](screenshots/02_sign_in.png) | ![Create Account](screenshots/03_create_account.png) | ![Live Demo](screenshots/04_live_demo.png) |

Files:
- `docs/upgrade/screenshots/01_welcome.png` (`257,420` bytes)
- `docs/upgrade/screenshots/02_sign_in.png` (`73,171` bytes)
- `docs/upgrade/screenshots/03_create_account.png` (`110,779` bytes)
- `docs/upgrade/screenshots/04_live_demo.png` (`72,813` bytes)

---

## 4. Verified Technical Achievements

1. **End-to-End Encrypted Messaging & Voice Notes:** Implemented `X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305` message envelopes (`v1`–`v2`) with AAD binding, recovery-code key restoration, encrypted voice-note attachment keys embedded inside envelopes, idempotent `client_id` delivery, replies/reactions/edits/tombstones/pins, encrypted offline outbox, and client-side decrypted search (`38/38` mobile/E2EE unit tests + UPG-11 Scenarios A, B, H).
2. **Explainable Reciprocal Recommendation Engine:** Replaced naive interest counting with pure Jaccard + categorical/language/intention scoring (`content-v1`), geometric-mean reciprocal blending, hard safety/eligibility constraints, cursor pagination, and transparent `recommendation_reasons` without leaking private preferences.
3. **Privacy-Preserving AI Integration:** Built a swappable AI adapter (`RuleBasedAiProvider` default + optional server-side `OpenAiCompatibleProvider`) supporting conversation starters, draft rewrites, client-decrypted translation, profile writing assistance, and deterministic photo quality checks—with strict prompt-injection defenses (`24/24` passing), per-user quotas, explicit consent gates, and zero autonomous message sending.
4. **Live Browser-Verified WebRTC Calling:** Built a server-authorized 10-state call machine, rate-limited Socket.IO SDP/ICE signaling, short-lived HMAC-SHA1 ephemeral TURN credential generator, mid-call block termination, and live 2-peer Chromium Web-to-Web audio (`3,806`/`4,287` B, `79` pkts) and video (`96,454`/`102,197` B, `36` decoded frames) DTLS-SRTP media verification.
5. **Durable Background Jobs & Horizontal Scalability:** Implemented a PostgreSQL transactional notification outbox (`FOR UPDATE SKIP LOCKED`, exponential backoff, dead-letter queue, crash recovery), standalone `worker.js` with advisory-lock replica deduplication, optional zero-dependency Redis Socket.IO backplane + atomic `SET NX PX` socket tickets, S3 SigV4 / `local_fs` object storage adapter with staged migration, Prometheus `/metrics`, and a verified `pg_dump` -> `psql` backup/restore drill (`28` migrations, SHA-256 media & E2EE fidelity verified).
6. **Rigorous Automated QA:** Verified `131` backend unit tests, `123` real-PostgreSQL integration tests, `18` core E2E checks, `9` full-journey Scenarios A–H + Demo Isolation, `15` multi-viewport Chrome responsive/accessibility checks (`0` overflow, `0` JS errors), `0` TypeScript errors, `0` ESLint warnings, and `0` critical npm advisories.

---

## 5. AI & Safety Evaluation Summary (Truthful Scope)

- **Reciprocal Recommendations (`npm run eval:recommendations`):** Deterministic synthetic evaluation demonstrates `content-v1` achieves `NDCG@5 = 0.966` vs. recency/common-interest baselines with **0 safety constraint violations**. *Limitation:* Synthetic evaluation validates ranking logic only; **real-world user preference accuracy is UNVERIFIED** without real interaction history.
- **AI Communication Assistant (`npm run eval:ai`):** `24/24` automated checks pass across benign starters, rewrites, prompt-injection attempts, factual-consistency guards, and provider-failure fallback. *Limitation:* Default provider is deterministic rule-based (`rule-based-v1`); Sinhala (`si`) and Tamil (`ta`) require native-speaker evaluation.
- **Safety & Scam Heuristics (`npm run eval:safety`):** `15/15` scam pattern checks and `6/6` behavior-risk scenarios pass with `0` false positives on high-activity legitimate accounts. *Limitation:* Supervised ML fraud classification is deferred (`DEFERRED_BLOCKED`) until authorized labeled moderation data exists.

---

## 6. Performance Evaluation Summary

Measured on local developer workstation (`13th Gen Intel Core i9-13900HX`, `31.75 GB` RAM, Windows 11, PostgreSQL `18`, `PG_POOL_MAX=20`):
- **Query Plans (`scripts/explain-queries.js`):** All `7` hot-path queries (discovery, recommendations, matches, conversation pagination, read state, moderation queue, notifications) use targeted indexes executing in `0.075`–`3.492 ms`.
- **Staged Synthetic Load Test (`scripts/load-test.js`):** Tested at `50`, `100`, `250`, and `500` concurrent simulated HTTP+Socket clients with **0 HTTP errors**, **0 duplicate messages**, and **0 lost socket deliveries**, peaking at **568.0 req/s** (`P95` latency rising to `735 ms` at 500 concurrent clients due to PostgreSQL pool queuing of `827` waiters under `PG_POOL_MAX=20`).
- **Backup & Restore Drill (`scripts/verify-backup-restore.js`):** Full logical `pg_dump` (`128,683` bytes) completed in `407.5 ms` and clean restore via `psql` into an isolated database completed in `769 ms`.

*Truthfulness note:* These numbers represent local synthetic benchmarks on a single workstation, not public multi-region production capacity.

---

## 7. Security Limitation Summary

- Static X25519 device keys do not provide Double Ratchet per-message forward secrecy.
- **No independent third-party cryptographic or penetration audit has been conducted yet** (mandatory gate prior to public launch).
- Physical Android/iOS hardware, Firefox/Safari, external TURN relay traversal, live push credentials, and legal retention review remain explicitly documented as **BLOCKED** for public production.

---

## 8. 5-Minute Live Demonstration Script

1. **Launch Locally:** Start `npm run dev:backend`, `npm --prefix backend run worker`, `npm run dev:mobile` (press `w`), and `npm --prefix admin run dev`.
2. **Isolated Two-Device Demo (`04_live_demo.png`):** Click **Live Demo**, pick a fictional persona, generate the single-use second-device link, and open it in an incognito tab.
3. **Reciprocal Discovery & Explanations:** Show the discovery card with `compatibility_score` and human-readable `recommendation_reasons` (pointing out zero private preference leakage).
4. **Encrypted Chat + Voice + AI Helpers:** Send an E2EE text message, reply, react, record/play an encrypted web voice note, open **Conversation Starters** (showing the rule-based baseline label and editable draft), and inspect a scam-link warning rendered locally on the client.
5. **Live Browser WebRTC Call:** Trigger an audio/video call between the two browser tabs, verify media state transitions, then demonstrate immediate call termination upon blocking.
6. **Moderation & Observability:** Submit a member report, open the Admin Dashboard (`http://localhost:5174`) to inspect the audited moderation queue, and query `/readyz` and `/metrics` on `http://localhost:3000`.
