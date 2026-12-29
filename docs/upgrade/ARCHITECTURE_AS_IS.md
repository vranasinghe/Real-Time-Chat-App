# Dateza — Architecture As-Is (`UPG-00`)

Code-verified architectural documentation of the Dateza platform as of `2026-12-28` (`HEAD c102cf2` / `origin/main e2ec9ac`, including uncommitted local notification WIP where explicitly noted).

---

## 1. High-Level Topology

```mermaid
flowchart LR
    subgraph Clients
        Web["Expo Web SPA\n(Vercel)"]
        Native["Expo Native App\n(Android / iOS)"]
        AdminUI["Admin SPA\n(Vite / React on Vercel)"]
    end

    subgraph Edge["Vercel Edge Rewrites"]
        WebProxy["/api/* -> Render /api/*"]
        AdminProxy["/api/admin/* -> Render /api/admin/*"]
    end

    subgraph Backend["Render Single Node.js 22 Instance (free tier)"]
        Express["Express 4 REST API\n(helmet, cors, in-memory rate limits)"]
        SocketIO["Socket.IO 4 Server\n(in-memory adapter & presence Map)"]
        Timers["30s setInterval Cleanup\n(ephemeral media, demo rooms, reviewed photos)"]
    end

    subgraph Storage["External Neon PostgreSQL"]
        PG["PostgreSQL 18\n(21 tables + BYTEA images/media/private photos)"]
    end

    subgraph External["Optional External Providers"]
        Google["Google OAuth 2.0"]
        Resend["Resend Email API\n(unconfigured in render.yaml)"]
    end

    Web -->|"REST (HttpOnly Cookie + CSRF)"| WebProxy --> Express
    Web -->|"WS direct (30s single-use ticket)"| SocketIO
    Native -->|"REST (Bearer JWT)"| Express
    Native -->|"WS direct (Bearer JWT)"| SocketIO
    AdminUI -->|"REST (SameSite=Strict cookie + CSRF)"| AdminProxy --> Express
    Express --> PG
    SocketIO --> PG
    Timers --> PG
    Express -.-> Google
    Express -.-> Resend
```

---

## 2. Web & Native Communication Paths

| Channel | Web (Standard Account) | Web (Live Demo Tab) | Native (iOS / Android) | Admin Dashboard |
| --- | --- | --- | --- | --- |
| **REST Base URL** | Same-origin `""` -> Vercel `/api/*` rewrite (`mobile/vercel.json:10-13`) | Same-origin `""` -> Vercel `/api/*` rewrite | Direct `BACKEND_URL` (`mobile/lib/config.ts:64-70`) | Same-origin `/api/admin/*` -> Vercel rewrite (`admin/vercel.json:4-8`) |
| **Session Credential** | `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookie `dateza_session` (7d) | Per-tab `window.sessionStorage` JWT sent as `Authorization: Bearer` (`mobile/lib/tokenStore.ts:15-38`) | OS Keychain/Keystore via `expo-secure-store` (`dateza.session.token`, 30d), sent as `Authorization: Bearer` | `HttpOnly`, `SameSite=Strict`, `Secure` (prod) opaque token cookie `dateza_staff` (30m idle / 8h max, `Path=/api/admin`) |
| **CSRF Protection** | Required on cookie state changes: `X-Requested-With: dateza` + `Origin` in `CORS_ORIGIN` (`backend/session.js:55-60`) | Exempt (Bearer header) | Exempt (Bearer header) | Required on all non-GET: `X-Requested-With: dateza-admin` + exact `Origin === ADMIN_ORIGIN` (`backend/admin/session.js:20-25`) |
| **Socket.IO Transport** | Direct to `BACKEND_URL`; requests 30s single-use ticket via `POST /api/auth/socket-ticket` on every connect (`mobile/lib/store.ts:1118-1123`) | Direct to `BACKEND_URL`; same single-use ticket fetched using per-tab Bearer token | Direct to `BACKEND_URL`; passes `{ token }` in handshake `auth` | None (HTTP polling/manual refresh only) |
| **Private Media Load** | Same-origin `/api/media/*` & `/api/private-photos/*` with cookie (`crossOrigin="use-credentials"`) | `authFetch` -> `URL.createObjectURL(blob)` (`mobile/lib/media.ts:26-44`) | Direct `BACKEND_URL` + `Authorization: Bearer` header | Same-origin `<img src="/api/admin/reports/:id/photo">` with `dateza_staff` cookie |

---

## 3. REST API Contract Summary

Global middleware order (`backend/index.js:36-168`): `trust proxy` -> `helmet()` -> `cors()` -> request logger -> `/healthz` & `/readyz` -> **`/api/images` & `/api/media` (mounted BEFORE `express.json` and BEFORE `apiLimiter`)** -> `express.json(100kb)` -> `/public` static -> `authLimiter` (100/15m on `/api/auth`) -> `apiLimiter` (300/1m on `/api`) -> routers -> JSON 404 -> error handler.

| Domain | Endpoints | Policy Tier | Key Source |
| --- | --- | --- | --- |
| **Health & Static** | `GET /healthz`, `GET /readyz`, `GET /`, `GET /public/*` | `public` | `backend/index.js:81-149` |
| **Auth & Session** | `POST /api/auth/{register,signup,login,logout}`, `GET /api/auth/config`, `POST /api/auth/password-reset/{request,confirm}` | `public` | `backend/auth.js`, `backend/accountSecurity.js` |
| **Auth (Signed-In)** | `GET /api/auth/me`, `POST /api/auth/{complete-setup,logout-all,change-password}`, `POST /api/auth/verify-email/{request,confirm}`, `POST /api/auth/socket-ticket` | `session` (`socket-ticket`: `eligible`) | `backend/auth.js`, `backend/accountSecurity.js` |
| **Google OAuth** | `GET /api/auth/google/{url,callback,mock-login}`, `GET /api/auth/oauth/google/start`, `POST /api/auth/oauth/exchange` | `public` | `backend/oauth.js` |
| **Live Demo** | `GET /api/auth/demo/status`, `POST /api/auth/demo`, `POST /api/auth/demo/join`; `GET /api/auth/demo/current`, `POST /api/auth/demo/{invite,reset}` | `public` / `session` (host-only for invite/reset) | `backend/demo.js` |
| **Onboarding** | `GET /api/onboarding`, `PATCH /api/onboarding/:step`, `POST /api/onboarding/complete` | `session` (underage locked to `birthday`) | `backend/onboarding.js` |
| **Profile Images** | `POST /api/images` (8 MB JSON base64, blocks demo), `GET /api/images/:id` | `adult` / `public` | `backend/images.js` |
| **Discovery & Swipes** | `GET /api/profiles/{discovery,likes-you}`, `POST /api/swipes`, `POST /api/swipes/reset` | `eligible` | `backend/profiles.js`, `backend/swipes.js` |
| **Matches & Chat** | `GET /api/matches`, `GET /api/matches/conversations`, `POST /api/matches`, `POST /api/matches/quick`, `DELETE /api/matches/:matchId`, `GET/POST /api/matches/:matchId/messages`, `POST /api/matches/:matchId/read` | `eligible` | `backend/matches.js`, `backend/safetyRoutes.js` |
| **Safety** | `POST /api/safety/blocks` (blocks demo), `POST /api/safety/reports` | `eligible` | `backend/safetyRoutes.js` |
| **Ephemeral Media & Stories** | `POST /api/media` (25 MB raw), `GET /api/media/:id`, `GET/POST /api/stories`, `DELETE /api/stories/:id` | `eligible` | `backend/media.js` |
| **Private Photos** | `GET/POST /api/private-photos`, `GET/DELETE /api/private-photos/:id`, `GET /api/private-photos/matches/:matchId`, `PUT/DELETE /api/private-photos/matches/:matchId/share` | `eligible` | `backend/privatePhotos.js` |
| **E2EE Keys** | `GET/PUT /api/keys/me` | `eligible` | `backend/encryptionKeys.js` |
| **Admin Moderation** | `POST /api/admin/login`, `GET /api/admin/me`, `POST /api/admin/logout`, `GET /api/admin/reports`, `GET /api/admin/reports/:id`, `GET /api/admin/reports/:id/photo`, `POST /api/admin/reports/:id/{resolve,suspend,ban,reinstate}` | `admin.enabled` + `staff` (`ban`/`reinstate`: `admin`) | `backend/admin/routes.js` |

*(Complete route-to-tier mapping is enforced mechanically by `backend/test/eligibility.test.js:177-299`.)*

---

## 4. Socket.IO Event Architecture

- **Addressing model (`backend/realtime.js`):** Every authenticated socket auto-joins `user:<userId>` (and `live-demo:<roomId>` if demo). Events are emitted to user rooms (`emitToUsers` / `emitToMatch`), avoiding per-match room desynchronization across devices.
- **Presence (`backend/index.js:203-243`):** In-memory `socketCounts` Map tracks concurrent connections per user; transitions `0 <-> 1` update `profiles.is_online` and fan out `status_change` to active match partners.

| Direction | Event | Payload | Trigger / Source |
| --- | --- | --- | --- |
| Client -> Server | `join_room` | `matchId: string` | Legacy room join (re-verifies session, eligibility & `findMatch`, `index.js:208`) |
| Client -> Server | `leave_room` | `matchId: string` | Leaves match room (`index.js:221`) |
| Server -> Client | `new_message` | Full `messages` row | `POST /api/matches/:matchId/messages` (`matches.js:249`) |
| Server -> Client | `messages_read` | `{ match_id, last_read_message_id, user_id }` | `POST /api/matches/:matchId/read` (`matches.js:296`) |
| Server -> Client | `match_created` | `{ match_id }` | Mutual swipe (`swipes.js:124`) |
| Server -> Client | `like_received` *(uncommitted WIP)* | `{ from_user_id, direction }` | One-way like/super-like (`swipes.js:126`) |
| Server -> Client | `status_change` | `{ userId, is_online }` | Socket connect/disconnect (`index.js:239`) |
| Server -> Client | `connection_removed` | `{ match_id \| null }` | Block or unmatch (`memberSafety.js:36`) |
| Server -> Client | `stories_changed` | *(none)* | Story created, deleted, or expired (`media.js:111`) |
| Server -> Client | `media_expired` | `{ match_id }` | 30s cleanup expires chat image (`media.js:155`) |
| Server -> Client | `private_photos_changed` | `{ match_id }` | Share granted/revoked or photo added/deleted (`privatePhotos.js:64`) |
| Server -> Client | `encryption_key_changed` | `{ user_id }` | `PUT /api/keys/me` rotation (`encryptionKeys.js:102`) |
| Server -> Client | `demo_ended` | *(none)* | Demo room expiry, reset, or guest replacement (`demo.js:123,205`) |

---

## 5. Database Relationships (21 Tables, Migrations `001`–`020`)

```mermaid
erDiagram
    demo_rooms ||--o{ profiles : "demo_room_id (CASCADE)"
    demo_rooms ||--o{ user_reports : "demo_room_id (CASCADE)"
    profiles ||--o{ swipes : "swiper_id / swipee_id"
    profiles ||--o{ matches : "user_a / user_b"
    matches ||--o{ messages : "match_id"
    matches ||--o{ match_reads : "match_id"
    profiles ||--o{ images : "owner_id (SET NULL)"
    profiles ||--o{ ephemeral_media : "owner_id"
    matches ||--o{ ephemeral_media : "match_id"
    ephemeral_media ||--o| stories : "media_id"
    ephemeral_media ||--o{ messages : "media_id"
    profiles ||--o| user_preferences : "user_id"
    profiles ||--o{ privacy_consents : "user_id"
    profiles ||--o{ auth_codes : "user_id"
    profiles ||--o{ oauth_exchange_codes : "user_id"
    profiles ||--o{ user_blocks : "blocker_id / blocked_id"
    profiles ||--o{ private_photos : "owner_id"
    matches ||--o{ private_photo_shares : "match_id"
    profiles ||--o{ encryption_keys : "user_id"
    profiles ||--o| encryption_backups : "user_id"
    admin_users ||--o{ admin_sessions : "staff_id"
    admin_users ||--o{ audit_events : "staff_id"
    admin_users ||--o{ user_reports : "reviewed_by"
```

*Standalone / decoupled tables:* `schema_migrations`, `oauth_transactions`, and intentionally FK-free evidence columns in `user_reports` (`reporter_id`, `reported_id`, `match_id`, `message_id`, `private_photo_id`) so safety reports survive account/entity deletion.

---

## 6. Authentication, Authorization & Admin Permissions

1. **Member Policy Tiers (`backend/eligibility.js`):**
   - `public`: unauthenticated (auth, OAuth, health, public profile images).
   - `session`: valid JWT + matching `token_version` + active/pending_deletion standing + valid demo room if demo.
   - `adult`: `session` + active + UTC age >= 18 (`POST /api/images`).
   - `eligible`: `adult` + not `pending_deletion` + verified email (when `requireEmailVerification` enabled) + `profile_completed_at IS NOT NULL`. Required on all dating, messaging, media, safety, and key routes.
2. **Admin Isolation (`backend/admin/`):**
   - Disabled (`404`) unless both `ADMIN_ORIGIN` and `ADMIN_TOTP_KEY` (≥32 chars) are configured.
   - Completely separate identity tables (`admin_users`, `admin_sessions`, `audit_events`); member JWTs are never accepted.
   - Password (bcrypt 12) + RFC 6238 SHA-1 TOTP (secrets encrypted with AES-256-GCM via HKDF-SHA256 + `staffId` AAD; atomic `totp_last_step` replay lock).
   - **Roles:**
     - `moderator`: read non-demo reports & reported photos, resolve/close reports, suspend `active` members (`1d`/`7d`/`30d`/indefinite).
     - `admin`: all moderator permissions + `ban` (`active`/`suspended`) + `reinstate` (`suspended`/`banned`).
   - **Auditability:** Append-only `audit_events` trigger blocks `UPDATE`/`DELETE` (note: does not block `TRUNCATE`).

---

## 7. Encryption Trust Boundaries

- **Primitives (`mobile/lib/e2ee/core.ts`, `backend/messageEnvelope.js`):** Static X25519 DH -> HKDF-SHA256 conversation key -> per-message 32B salt -> HKDF-SHA256 message key -> `(encKey[32], nonce[12], commitment[32])` -> ChaCha20-Poly1305 with AAD bound to `["dateza-message", match_id, sender_id, kind, client_id]` (or `["dateza-note", senderId, recipientId]`, `"dateza-photo"`, `["dateza-backup", userId]`).
- **What the server CANNOT read:** Encrypted message text, encrypted swipe notes, encrypted chat photos (`application/octet-stream`), and 120-bit recovery-code key backups (`encryption_backups.backup`).
- **What the server CAN see / control:**
  - All metadata (participants, timestamps, `kind`, `client_id`, approximate length, `media_id`, read cursors, online status).
  - Public key directory (`encryption_keys`) — clients rely on TOFU + out-of-band 60-digit safety numbers (`SafetyNumber.tsx`) to detect key substitution.
  - Plaintext stories, profile photos, and private photo albums (explicitly **not E2EE**).
  - Single-message plaintext **only** when a participant voluntarily submits that message's `messageKey` in a safety report (verified via constant-time commitment check before decryption).
- **Known cryptographic & client storage boundaries:**
  - **No forward secrecy (no Double Ratchet):** Static X25519 identity keys mean key compromise exposes historical/future ciphertext under that key.
  - **Web key storage:** Private keys & recovery codes live in plaintext `window.localStorage` (`mobile/lib/e2ee/vault.ts:44-59`) and survive `401` session expiry (`RISK-07`).
  - **In-memory cache:** `memo` in `mobile/lib/e2ee/index.ts:190-196` retains decrypted plaintexts & private keys until overwritten rather than clearing on `stop()`.

---

## 8. Media Upload Lifecycle

1. **Profile Photos (`backend/images.js`, table `images`):** Base64 JSON (≤5 MB decoded, max 50/user, magic-byte checked) -> Postgres `BYTEA` -> served **publicly** at `GET /api/images/:id` (`max-age=31536000, immutable`). **Never deleted** even on photo removal or profile deletion.
2. **Ephemeral Chat Photos & Stories (`backend/media.js`, tables `ephemeral_media`, `stories`):** Raw binary upload (≤5 MB photo / ≤25 MB video, max 100 items or 250 MB active/user) -> Postgres `BYTEA` with 12h TTL -> gated `GET /api/media/:id` (`Cache-Control: private, no-store`, `Range` supported via full-row read + `subarray`) -> deleted every 30s by `cleanupExpiredMedia`.
3. **Private Photo Albums (`backend/privatePhotos.js`, tables `private_photos`, `private_photo_shares`):** Raw binary upload (≤5 MB, max 6/user, magic-byte checked) -> Postgres `BYTEA` -> gated to owner + explicitly shared active matches -> hard-deleted on owner delete unless an open `user_reports` row references it (soft-deleted via `deleted_at`, then hard-deleted by 30s `purgeReviewedPhotos` once all referencing reports close).

---

## 9. Demo Isolation

- `demo_rooms` isolates each public demo session by `demo_room_id` UUID (`backend/demoAudience.js`: `sameAudience`/`visibleTo` checked on discovery, likes, swipes, quick-match, stories, and reports).
- Demo reports (`is_demo = true`) are excluded from `/api/admin/reports` (`backend/admin/reports.js:11,42`).
- Demo accounts cannot use password login/reset, upload profile photos, block, or unmatch.
- **Confirmed leaks/gaps:** Demo users can mutate their preconfigured profile via `PATCH /api/onboarding/:step` (`RISK-10`), and demo rooms share the production Postgres instance with unbounded 2.47 MB `BYTEA` inserts (`RISK-01`).

---

## 10. Current Infrastructure Bottlenecks

1. **PostgreSQL as Blob Storage:** Storing 5–25 MB `BYTEA` images/videos directly in Neon Postgres bloats storage/backups, saturates the 10-connection pool (`PG_POOL_MAX=10`), and causes 25 MB heap spikes per `Range` chunk on video playback (`RISK-03`).
2. **Single-Instance In-Memory State:** Socket.IO rooms, `socketCounts` presence Map, `usedTickets` single-use socket tickets, and all `express-rate-limit` counters live in Node process memory (`RISK-04`) — blocking horizontal scaling and losing brute-force counters on Render free-tier sleep.
3. **Render Free-Tier Constraints:** 512 MB RAM ceiling, ~50 s cold starts after inactivity, dropped WebSockets, and halted 30s cleanup intervals while asleep.
4. **Missing Query Indexes & Unpruned Auxiliary Tables:** Missing reverse index on `user_blocks(blocked_id, blocker_id)`, `audit_events(target_id, id DESC)`, discovery filter indexes on `profiles`, `ephemeral_media(match_id)`, and `private_photos(deleted_at)`; no scheduled pruning of `auth_codes` or `admin_sessions` (`RISK-15`).
5. **Client Bundle Size:** Web export produces a single `4.61 MB` JS entry bundle without route-level splitting.
