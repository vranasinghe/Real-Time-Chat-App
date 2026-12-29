# Dateza — AI-Powered Secure Dating & Social Discovery Platform

Dateza is a full-stack cross-platform dating and real-time communication platform built with React Native (Expo SDK 54), Node.js 22, Express, Socket.IO, PostgreSQL, and a React + Vite staff moderation dashboard. It combines explainable reciprocal recommendations, end-to-end encrypted messaging and voice notes, consent-gated AI communication tools, browser-verified WebRTC calling, durable notification delivery, and an auditable human-in-the-loop safety pipeline.

> **Scope & Truthfulness Notice:** Dateza is an engineering portfolio and local MVP platform, not a replacement for commercial dating networks. Several public-production prerequisites—including an independent third-party cryptographic audit, physical Android/iOS device verification, live external TURN relay testing, native-speaker Sinhala/Tamil AI evaluation, and legal/retention sign-off—remain explicitly documented as **BLOCKED** in [`docs/upgrade/12_RELEASE_READINESS.md`](docs/upgrade/12_RELEASE_READINESS.md) and [`docs/upgrade/12_KNOWN_LIMITATIONS.md`](docs/upgrade/12_KNOWN_LIMITATIONS.md).

---

## Problem Statement

Modern dating platforms face competing engineering constraints:
- **Discovery quality vs. safety:** Naive recency or common-interest counts ignore reciprocal preferences, while opaque black-box models can hide bias or leak private settings.
- **Real-time privacy vs. helpful AI:** End-to-end encryption protects private conversations from server inspection, yet users still want conversation starters, draft rewrites, translation, and scam warnings without silently uploading chat history.
- **Operational reliability:** Single-process in-memory sockets, client-computed notifications, and database-only media create bottlenecks when scaling beyond one process.

Dateza addresses these constraints with modular, verifiable subsystems where safety and cryptographic boundaries are enforced in code and tested against real PostgreSQL and live browser peers.

---

## Core Functionality

| Area | Implemented Capabilities | Verification Status |
| --- | --- | --- |
| **Security & Account Lifecycle** (`UPG-01`) | HttpOnly cookie + CSRF sessions (web), SecureStore bearer sessions (native), one-time socket tickets, token-version session revocation, adult eligibility checks, verification status model, deactivation, deletion lifecycle, data export, policy consent versioning, TOTP step-up admin auth | Automated unit & PostgreSQL integration tests passing (`131` backend unit, `123` integration) |
| **Reciprocal Recommendations & Evaluation** (`UPG-02`, `UPG-03`) | Hard reciprocal safety/preference filters, pure Jaccard + categorical/language/intention scoring (`content-v1`), geometric-mean reciprocal blending, explainable match reasons, cursor pagination, consent-aware event telemetry, offline evaluation harness (`Precision@K`, `Recall@K`, `NDCG@K`, `MRR`, coverage) | Deterministic offline eval passing (`0` safety violations); real-world effectiveness **UNVERIFIED** (synthetic eval only) |
| **Encrypted Real-Time Messaging** (`UPG-04`) | X25519 + HKDF-SHA256 + ChaCha20-Poly1305 message envelopes (`v1`–`v2`), recovery codes, idempotent `client_id` delivery, replies, reactions, edits, tombstones, pinned messages, ephemeral authorized typing indicators, encrypted offline outbox, client-side decrypted search | Unit, integration, E2E, and UPG-11 Scenarios A & H passing |
| **Encrypted Voice Messages** (`UPG-05`) | Client-side authenticated voice-note encryption (key embedded inside E2EE envelope), authorized upload/download with TTL expiry, web recording & playback, consent-gated ephemeral transcription interface (`disabled` by default unless configured) | Round-trip crypto, auth, and UPG-11 Scenario B passing; native iOS/Android mic & transcription provider **BLOCKED** |
| **AI Communication & Profile Assistant** (`UPG-06`) | Provider adapter interface (deterministic rule-based baseline default; optional server-side LLM adapter), conversation starters, draft rewrites, user-initiated client-decrypted translation (`en` verified baseline; `si`/`ta` marked experimental), profile writing assistant, deterministic photo quality checks, prompt-injection guards, per-user quotas | `24/24` automated AI evaluation checks passing; external LLM & native `si`/`ta` review **BLOCKED** |
| **Safety & Content Moderation** (`UPG-07`) | Explainable behavior-based risk engine, client-side scam link/text warnings, public media MIME/signature/EXIF sanitization & moderation status, human-in-the-loop admin queue with case assignment, evidence access audit trail, temporary restrictions, appeals (AI never permanently bans) | `15/15` scam + `6/6` risk checks & admin integration tests passing; supervised ML deferred (**BLOCKED** on labeled data) |
| **Push Notifications & Durable Worker** (`UPG-08`) | Persistent server-backed Notification Center, transactional PostgreSQL outbox (`FOR UPDATE SKIP LOCKED`), exponential backoff + dead-letter queue, standalone `node worker.js`, generic E2EE-safe push payloads, device registration & preferences | Unit, integration, and crash-recovery tests passing; live Expo/FCM/APNs & VAPID browser push **BLOCKED** on credentials/devices |
| **WebRTC Audio & Video Calling** (`UPG-09`) | Server-authorized 10-state call machine, rate-limited Socket.IO SDP/ICE signaling, short-lived HMAC-SHA1 ephemeral TURN config generator, relay-only option, mid-call block termination, minimal call metadata history (no call recording) | Live 2-peer Chromium Web-to-Web audio & video DTLS-SRTP media verified; native iOS/Android & external TURN relay **BLOCKED** |
| **Scalable Backend & Observability** (`UPG-10`) | Optional zero-dependency Redis backplane (multi-instance Socket.IO, atomic `SET NX PX` tickets, TTL presence), pluggable private object storage (`postgres` \| `local_fs` \| `s3` SigV4) with staged migration script, `X-Request-Id`, `/healthz`, `/readyz`, Prometheus `/metrics`, PostgreSQL advisory-lock worker deduplication | 2-instance Socket.IO integration, failure recovery, `EXPLAIN ANALYZE` (7 queries), and staged load test (`50`–`500` clients) verified |

---

## Technology Stack

- **Runtime:** Node.js **22.x** (`.nvmrc`; also verified locally on Node.js 24.x)
- **Client (`mobile/`):** React Native, **Expo SDK 54** (`expo ~54.0.35`), **Expo Router 6** (`expo-router ~6.0.24`), TypeScript, Zustand, WebRTC (`RTCPeerConnection` on Web), Web Crypto / TweetNaCl-compatible primitives
- **Backend (`backend/`):** Express 4, Socket.IO 4, PostgreSQL (`pg`, 28 sequential SQL migrations `001`–`030`), standalone background worker (`worker.js`), optional Redis backplane, optional S3-compatible object storage
- **Admin Dashboard (`admin/`):** React 19, TypeScript, Vite, TOTP step-up authentication
- **Deployment Configs:** Vercel (`mobile/vercel.json`, first-party `/api/*` proxy), Render (`render.yaml`), GitHub Actions (`.github/workflows/ci-cd.yml`)

---

## System Architecture

```mermaid
flowchart LR
  subgraph Clients
    Web["Expo Web Client\n(Vercel / Browser)"]
    Native["Expo Native App\n(Android / iOS — Code Ready,\nDevice QA Blocked)"]
    Admin["Admin Dashboard\n(React + Vite)"]
  end

  subgraph Backend["Modular Node.js Backend (backend/)"]
    API["Express REST API\n+ Socket.IO Server"]
    Worker["Standalone Worker\n(node worker.js)\nOutbox & Cleanup"]
    Rec["Reciprocal Rec Engine\n(content-v1)"]
    AI["AI Provider Adapter\n(Rule-Based Default)"]
    Safety["Risk Engine &\nModeration Queue"]
    Calls["WebRTC Call State Machine\n& Ephemeral TURN Signer"]
  end

  subgraph DataInfra["Data & Optional Distributed Infra"]
    PG[("PostgreSQL\n28 Migrations + Outbox")]
    Redis[("Optional Redis\nPub/Sub Backplane,\nTickets, Presence")]
    Obj[("Private Object Storage\npostgres | local_fs | S3")]
  end

  Web -->|HTTPS Cookie + CSRF / Socket Ticket| API
  Native -->|HTTPS Bearer / Socket Token| API
  Admin -->|Admin Cookie + TOTP Step-Up| API

  API --> Rec
  API --> AI
  API --> Safety
  API --> Calls
  API --> PG
  API -.->|Optional Multi-Instance| Redis
  API --> Obj

  Worker -->|FOR UPDATE SKIP LOCKED\n+ Advisory Locks| PG
  Worker --> Obj

  Web <-->|DTLS-SRTP Audio/Video\nDirect or TURN Relay| Web
```

---

## AI Recommendation & Safety Workflows

### Reciprocal Recommendation Pipeline (`UPG-02` / `UPG-03`)
1. **Hard safety & reciprocal eligibility filters (SQL):** Excludes underage/ineligible/suspended accounts, blocks, prior unmatches, existing swipes/matches, cross-demo leakage, and reciprocal age/gender/seeking constraints. A high score can never override a safety filter.
2. **Pure content scoring (`backend/recommendations.js`):** Computes bounded scores using Jaccard interest similarity (40%), relationship intention alignment (20%), shared language compatibility (15%), and reciprocal preference alignment (25%), blended across both directions via geometric mean so one-sided high scores cannot mask a low reciprocal fit.
3. **Explainability & telemetry:** Returns plain-language `recommendation_reasons` without leaking the other member's private preference settings. Consent-aware interaction events separate real users from isolated demo rooms.

### Privacy-Preserving AI & Safety Architecture (`UPG-06` / `UPG-07`)
- **Zero server-side chat snooping:** Private messages remain end-to-end encrypted. Translation and smart replies decrypt strictly on the user's device and require explicit consent before any selected text is sent to an external provider. AI output is always an editable draft and can never auto-send messages.
- **Human-in-the-loop moderation:** The behavior-based risk engine produces explainable reasons from permitted metadata (rate limits, swipe velocity, reports). Public media is signature-validated, decoded, re-encoded, and EXIF-stripped. AI/rules may prioritize cases, but permanent account sanctions require authenticated human moderator action with TOTP step-up and audit logging.

---

## Encryption Scope & Limitations

- **What IS end-to-end encrypted:** 1:1 text messages, reply/edit payloads, and voice-note attachment keys (`X25519` key agreement + `HKDF-SHA256` + `ChaCha20-Poly1305` authenticated encryption with AAD binding sender, recipient, and conversation context; recovery-code key backup).
- **What is NOT E2EE:**
  - Server-side routing metadata (sender ID, recipient ID, match ID, timestamps, message IDs, reaction emoji metadata).
  - Public profiles, public bios, stories, and user-submitted moderation reports.
  - WebRTC media uses standard **DTLS-SRTP** hop/peer transport encryption rather than the text E2EE ratchet.
- **Cryptographic limitations:** Static per-device X25519 identity keys do **not** provide Double Ratchet per-message forward secrecy or post-compromise security. **No independent third-party cryptographic review has been performed yet**, which remains a mandatory gate prior to public production release.

---

## Real-Time Messaging Architecture (`UPG-04` / `UPG-10`)

- **REST-first persistence, Socket.IO fan-out:** Messages are persisted transactionally via REST with client-generated `client_id` idempotency keys, then fanned out to `user:<id>` rooms over Socket.IO (and across instances via Redis Pub/Sub when `REDIS_URL` is set).
- **Resilience:** Client maintains a durable encrypted offline outbox (`pending -> sending -> sent | failed`) that retries safely after reconnection without creating duplicates. Ephemeral typing indicators (`typing:start` / `typing:stop`) are server-authorized, throttled, auto-expiring, and never persisted.

---

## Installation & Local Setup

### Prerequisites
- **Node.js 22.x** (see [`.nvmrc`](.nvmrc))
- **PostgreSQL 16+** (verified locally with PostgreSQL 16 and 18)
- **Git**

### 1. Install Dependencies (Lockfile-Based)
```sh
npm ci --prefix backend
npm ci --prefix mobile
npm ci --prefix admin
```

### 2. Configure Environment Files
Copy [`backend/.env.example`](backend/.env.example) to `backend/.env` and [`mobile/.env.example`](mobile/.env.example) to `mobile/.env`.
- In `backend/.env`, set `DATABASE_URL` and a 32+ character random `JWT_SECRET`.
- To try the isolated two-device demo locally, set `DEMO_LOGIN_ENABLED=true`.
- Keep external paid services (AI LLM, Expo/VAPID Push, TURN, S3, Redis) unset for a zero-cost local MVP run.

### 3. Run Locally (Separate Terminals)
```sh
npm run dev:backend                  # Express API + Socket.IO on http://localhost:3000
npm --prefix backend run worker      # Optional standalone durable worker (notifications & cleanup)
npm run dev:mobile                   # Expo dev server (press 'w' for Web on http://localhost:8081)
npm --prefix admin run dev           # Optional staff moderation dashboard on http://localhost:5174
```

---

## Test & Verification Commands

All tests execute strictly against local isolated databases and refuse remote/production URLs:

```sh
npm run test:backend                              # 19 database-free backend unit suites (131 tests)
npm run test:integration                          # 12 PostgreSQL integration suites + 28 migrations (123 tests)
npm run test:e2e                                  # Isolated chat & image E2E suite (18 checks)
npm --prefix mobile test                          # 9 mobile/E2EE unit suites (38 tests)
npm --prefix mobile run typecheck                 # TypeScript strict check
npm --prefix mobile run lint -- --max-warnings 0  # ESLint zero-warning check
npm --prefix mobile run export:web                # Expo static web bundle export
npm --prefix admin run build                      # Admin dashboard TypeScript + Vite build
npm --prefix backend run eval:recommendations     # Deterministic recommendation evaluation
npm --prefix backend run eval:ai                  # Deterministic AI assistant & injection evaluation
npm --prefix backend run eval:safety              # Deterministic scam & risk-engine evaluation
node backend/scripts/run-upg11-e2e.js             # Full Scenarios A-H + Demo Isolation E2E (9/9)
node backend/scripts/verify-backup-restore.js     # Isolated PostgreSQL pg_dump -> psql restore drill
npm run audit:report                              # Dependency vulnerability summary (all + prod)
npm run test:all                                  # Combined local CI equivalent
```

---

## Two-Device Live Demo Instructions

When `DEMO_LOGIN_ENABLED=true` is configured in an isolated demo environment (never enabled on a real production database unless `DEMO_ENVIRONMENT=isolated` is set on a separate database):

1. Open the web app and choose **Live Demo**.
2. Select a fictional demo profile (e.g., Alex or Elena — explicitly labeled fictional).
3. Select **Create second-device link** (single-use invite; only a digest is stored server-side).
4. Open the link in a second browser tab/device and choose **Join demo chat**.
5. Exchange encrypted messages, reactions, replies, voice notes, AI conversation starters, or a Web-to-Web call inside the isolated 24-hour demo room. Demo events are strictly segregated from real member discovery, chat, moderation, and recommendation telemetry.

---

## Deployment Requirements

See [`docs/upgrade/12_DEPLOYMENT_RUNBOOK.md`](docs/upgrade/12_DEPLOYMENT_RUNBOOK.md) for the complete staging/production checklist, environment variable reference, migration runbook, backup/restore drill, and rollback procedure. Minimum staging/production requirements:
- Managed PostgreSQL with SSL (`?sslmode=require`) and automated encrypted backups
- Backend API (`node index.js`) + separate durable background worker (`node worker.js`)
- Optional Redis (`REDIS_URL`) when running 2+ backend replicas
- Private S3/R2/MinIO bucket (`OBJECT_STORAGE_DRIVER=s3`) for production media durability
- Verified email provider (`RESEND_API_KEY` + `MAIL_FROM`), short-lived TURN server (`WEBRTC_TURN_SHARED_SECRET`), and EAS/VAPID push credentials before enabling those optional features

---

## Known Limitations

Full details are documented in [`docs/upgrade/12_KNOWN_LIMITATIONS.md`](docs/upgrade/12_KNOWN_LIMITATIONS.md):
- **Public Production Status:** **BLOCKED** pending independent security/cryptographic review, legal/data-retention approval, physical Android/iOS testing, and external infrastructure provisioning.
- **Cryptography:** No Double Ratchet per-message forward secrecy; no independent third-party audit yet.
- **Mobile Hardware & Browsers:** Web UI and WebRTC verified on Chromium/Chrome across mobile, tablet, and desktop viewports (`375×812`, `768×1024`, `1440×900`); Firefox, Safari, physical Android, and physical iOS devices are **untested/blocked** due to hardware/OS availability.
- **WebRTC Calling:** Enabled on Web only (`isCallingSupported()`); native WebRTC and live external TURN relay traversal remain **blocked** on native dev-builds and TURN credentials.
- **AI & ML:** Default assistant uses deterministic rule-based templates (`rule-based-v1`). Recommendation offline metrics (`NDCG@5: 0.966`) reflect synthetic scenarios only — real-world user preference accuracy is **UNVERIFIED**. Sinhala (`si`) and Tamil (`ta`) translation/transcription require native-speaker evaluation. Supervised scam ML is deferred until authorized labeled data exists.
- **Dependencies:** `backend` (`0`) and `admin` (`0`) have zero npm advisories; `mobile` has `0` critical, `8` high, and `11` moderate advisories in transitive Expo/React Native tooling tracked for coordinated SDK upgrades.

---

## Engineering Audit & Portfolio Documentation

- [Final Audit Report (`12_FINAL_AUDIT.md`)](docs/upgrade/12_FINAL_AUDIT.md)
- [Requirements Traceability & Acceptance Matrix (`12_ACCEPTANCE_MATRIX.md`)](docs/upgrade/12_ACCEPTANCE_MATRIX.md)
- [Release Readiness Classification (`12_RELEASE_READINESS.md`)](docs/upgrade/12_RELEASE_READINESS.md)
- [Known Limitations (`12_KNOWN_LIMITATIONS.md`)](docs/upgrade/12_KNOWN_LIMITATIONS.md)
- [Portfolio Summary & Demo Script (`12_PORTFOLIO_SUMMARY.md`)](docs/upgrade/12_PORTFOLIO_SUMMARY.md)
- [Deployment & Backup/Restore Runbook (`12_DEPLOYMENT_RUNBOOK.md`)](docs/upgrade/12_DEPLOYMENT_RUNBOOK.md)
- [UPG-12 Completion Report (`12_COMPLETION_REPORT.md`)](docs/upgrade/12_COMPLETION_REPORT.md)

## License

See [LICENSE](LICENSE).
