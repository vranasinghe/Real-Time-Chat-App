# Private Photos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member keeps up to 6 private photos and shares the album with one match at a time by pressing a button.

**Architecture:** One new backend module owns the album, the shares and the permission rule, and serves photo bytes only after checking that rule in SQL. The app keeps the data in screen state, refreshes it on a content-free socket event, and never writes it to saved storage.

**Tech Stack:** Node 22, Express 4, PostgreSQL, Socket.IO; Expo SDK 54, React Native, Zustand.

**Spec:** `docs/superpowers/specs/2026-12-26-private-photos-design.md`

## Global Constraints

- At most 6 photos per member, 5 MB each; JPEG, PNG, WebP or GIF, identified from the bytes.
- Sharing is per match and needs at least one photo. A match alone reveals nothing.
- Anyone not allowed gets 404. Demo accounts get 403.
- Photo responses: `Cache-Control: private, no-store, max-age=0`.
- No new dependencies. No pronouns for members in the interface text.
- The work sits on top of uncommitted changes, so **nothing is committed by this plan**; the owner decides when.

## Review Focus

1. Two uploads at once when 5 photos are stored: exactly one succeeds. (Task 1)
2. A shares with B: A still cannot see B's photos, and A's other match cannot see A's. (Task 1)
3. The owner deletes a reported photo: hidden for everyone, evidence kept. (Task 2)
4. Sharing stops while the photo is open full screen: it closes. (Task 4)
5. The profile is switched or closed while photos load: the previous person's photos never appear. (Task 4)

---

### Task 1: Album, sharing and access rule (backend)

**Files:** Create `backend/migrations/017_private_photos.sql`, `backend/privatePhotos.js`. Modify `backend/index.js`. Test `backend/test/integration.test.js`, `backend/test/eligibility.test.js`.

**Produces:** module exports `{ router, lockSharedPhoto, purgeReviewedPhotos, MAX_PRIVATE_PHOTOS }`.

| Route under `/api/private-photos` | Success body |
|---|---|
| `GET /` | `{ photos: [{ id, url, created_at }], maximum, shared_with }` |
| `POST /` (raw bytes) | 201 `{ id, url, created_at }` |
| `GET /:id` | bytes |
| `DELETE /:id` | 204 |
| `GET /matches/:matchId` | `{ sharing, my_count, partner_sharing, photos }` |
| `PUT`, `DELETE /matches/:matchId/share` | `{ sharing }` |

Socket event `private_photos_changed { match_id }`.

- [x] Write failing integration tests: access matrix (401, stranger, unshared, shared, one direction only, other match, stop, unmatch, block, suspended); limits (type, size, 6, parallel); ownership; demo 403; events reach only the match concerned.
- [x] Add the 7 routes as `eligible` to the route inventory test. Run both; expect failures for missing routes.
- [x] Write the migration and module; mount beside the other API routes; uploads are raw bytes, which the JSON parser ignores.
- [x] Run both suites; expect all to pass.

### Task 2: Reports and evidence (backend)

**Files:** Modify `backend/safetyRoutes.js`, `backend/index.js` (cleanup). Test `backend/test/integration.test.js`.

**Consumes:** `lockSharedPhoto`, `purgeReviewedPhotos` from Task 1.
**Produces:** `POST /api/safety/reports` accepts `privatePhotoId` (UUID) with `matchId`.

- [x] Failing test: report a visible photo (201), duplicate (200), photo without `matchId` (400), a photo the reporter cannot see (404); the owner deletes it, it is 404 for both, the bytes remain; after `reviewed_at` is set, `purgeReviewedPhotos()` removes them.
- [x] Implement and run; expect pass.

### Task 3: App data layer and my album

**Files:** Create `mobile/lib/privatePhotos.ts`, `mobile/components/PrivatePhotoAlbum.tsx`. Modify `mobile/lib/media.ts`, `mobile/lib/store.ts`, `mobile/app/profile/edit-profile.tsx`.

**Produces:** `getAlbum()`, `addPrivatePhoto(photo: PickedImage)`, `removePrivatePhoto(id)`, `getMatchPhotos(matchId)`, `setSharing(matchId, on)`; store field `privatePhotosEvent: { matchId: string; n: number } | null`.

- [x] Treat `/api/private-photos/` as private in `media.ts`, sharing the local-file reader with the existing upload.
- [x] Build the album section with add, view, remove with confirmation, and "Shared with N matches".
- [x] `npx tsc --noEmit` and `npm run lint -- --max-warnings 0`; expect no errors or warnings.

### Task 4: The match's photos, share button and reporting (app)

**Files:** Create `mobile/components/MatchPrivatePhotos.tsx`. Modify `mobile/components/ProfileDetailsModal.tsx` (optional `matchId`), `mobile/components/SafetyActions.tsx` (optional `privatePhotoId`), `mobile/app/chat-thread.tsx`.

- [x] Build the section, share confirmation, full-screen view with Report, and the chat line "NAME shared private photos. View".
- [x] Type check and lint; expect clean.

### Task 5: Documents and full verification

**Files:** Modify `mobile/app/profile/privacy-policy.tsx`, `docs/implementation/API_REFERENCE.md`, `docs/implementation/KNOWN_LIMITATIONS.md`. Create `docs/implementation/PRIVATE_PHOTO_REVIEW_RUNBOOK.md`.

- [x] Update the documents.
- [x] Backend unit and integration suites, type check, lint, web export: all pass.
- [x] One browser session with the other member driven through the API, against a local backend: upload, share, view, stop sharing with the photo open.
