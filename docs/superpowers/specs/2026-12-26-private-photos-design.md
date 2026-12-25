# Private photos for matches: design

Date: 2026-12-26. Status: **approved by the owner on 2026-12-26**.

## Intent

After two members like each other, one can show the other several private photos that nobody else can see.

I take the purpose to be: give matches a reason to keep talking, and let members keep some photos off their public profile.

## Decided by the owner

- Private photos are visible only between two members who liked each other.
- A member can have several of them (more than 2).
- **Sharing is a button.** A match alone reveals nothing. The owner shares with each match separately.

## Goals

- A member keeps an album of up to 6 private photos.
- They share the album with one match, and can stop sharing at any time.
- The server checks permission on every photo request.
- Unmatch, block, suspension or stop sharing closes access from the next request.
- A private photo can be reported, and the evidence survives deletion.

## Non-goals (first version)

- Videos, a different photo selection per match, asking for access, "view once".
- Screenshot blocking. It cannot work on web, so the app warns instead.
- The offline demo, which hides the feature. (Live demo accounts were excluded at first; the owner asked for them later on 2026-12-26.)
- A moderator dashboard and automatic nudity detection.
- Telling members before a match that someone has private photos.

## This would be a failure even if it works

- A photo opens for anyone with the link.
- The owner does not realise who can see the album.
- A reported member deletes the photo and the evidence disappears.

## Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| Reuse profile photos (`images`) | Least work, but `/api/images/:id` needs no login and is cached for a year | Rejected |
| Reuse chat media (`ephemeral_media`) | Already private, but expires after 12 hours and each file belongs to one match | Rejected |
| Separate album, visible to every match | Simplest private version, but anyone who likes everybody can collect photos | Not chosen |
| **Separate album, shared per match** | One extra table and one extra tap; the owner controls who sees it | **Chosen by the owner** |

## What members see

**Edit Profile** gets a "Private photos" section:

```text
Private photos (4/6)
Only matches you share with can see these.
[img] [img] [img]
[img] [ + ]
Shared with 2 matches
```

- Tap `+` to pick and upload. Tap a photo to view it or remove it, with a confirmation.
- The album is shared as a whole. A photo added later is visible to everyone the album is already shared with, so the "Shared with N matches" line sits beside the add button.

**Chat, then the match's profile** gets:

```text
Elena's private photos
[img] [img] [img]            or "Elena hasn't shared private photos."

Your private photos (4)
[ Share with Elena ]         or [ Stop sharing ]
```

- Before the first share, a confirmation says: "Elena will see all 4 photos and any you add later. You can stop sharing at any time, but Elena could take a screenshot."
- With an empty album the button reads "Add private photos" and opens Edit Profile.
- When the other person is sharing, the chat shows a line, "Elena shared private photos. View", which opens the profile.
- Opening a photo shows it full screen with a Report button.
- If access ends while a photo is open, it closes.

The section appears only when the profile is opened from a chat, never from Discover, Explore or Likes.

## Rules

1. A viewer may load a photo only when **all** of these hold:
   - the viewer is eligible;
   - they have an active match with the owner (not ended, not blocked);
   - the owner has shared with that match;
   - the owner is still an eligible member;
   - the photo is not deleted.
2. The owner can always load their own photos that are not deleted.
3. Everyone else gets 404, the same answer as for a photo that does not exist.
4. At most 6 photos, 5 MB each, JPEG, PNG, WebP or GIF, identified from the file's bytes.
5. Sharing needs at least one photo. Sharing twice or stopping twice is harmless.
6. Responses are `private, no-store`. Photo lists are never written to the app's saved storage.
7. Photos already seen or saved by the other person cannot be taken back.

## Data: migration `017_private_photos.sql`

- `private_photos`: `id uuid`, `owner_id` (cascade on profile delete), `content_type`, `data bytea`, `bytes` (1 to 5 MB), `created_at`, `deleted_at` (null while visible). Index on `owner_id`.
- `private_photo_shares`: `match_id` (cascade), `owner_id` (cascade), `created_at`. Primary key `(match_id, owner_id)`.
- `user_reports`: add nullable `private_photo_id uuid`, without a foreign key, like the other evidence columns.

The migration only adds things, so the destructive-migration guard does not apply.

## API: new `backend/privatePhotos.js`, mounted at `/api/private-photos`

All routes use `authenticateToken` and `requireEligible`. Demo accounts can use them inside their own room.

| Route | Does |
|---|---|
| `GET /` | My photos, the maximum, and how many active matches I share with |
| `POST /` | Upload one photo as raw bytes; 409 when the album is full |
| `GET /:id` | Photo bytes, under the rules above |
| `DELETE /:id` | Remove my photo |
| `GET /matches/:matchId` | Whether I share, my photo count, whether they share, and their photos if so |
| `PUT /matches/:matchId/share` | Share my album with this match |
| `DELETE /matches/:matchId/share` | Stop sharing |

- Mount with the other API routes, so the general API rate limit applies. Uploads are raw bytes, which the global JSON parser ignores.
- Upload locks the owner's profile row so parallel uploads cannot pass 6. It has its own rate limit, 30 per 10 minutes.
- Share and stop use `findMatch(..., { lock: true })`, so they cannot race an unmatch.
- Reuse `activeMatch`, `findMatch`, `candidateSql` and `detectImageType`.

**Live updates.** The server emits `private_photos_changed { match_id }` after commit. Sharing or stopping notifies both people in that match. Adding or removing a photo notifies every active match the album is shared with. The event carries no photo data; the app asks again. Unmatch and block already send `connection_removed`.

## Reporting

- `POST /api/safety/reports` accepts `privatePhotoId` together with `matchId`. The reporter must be able to see the photo at that moment. If sharing has already stopped, they can still report the member, as today. The duplicate check includes the photo.
- If the owner deletes a photo that has an unreviewed report, the server sets `deleted_at`. It disappears for everyone, but the bytes stay for review. Otherwise the row is deleted immediately.
- The existing cleanup timer removes those hidden rows once all their reports have `reviewed_at` set.
- A short runbook gives the operator the queries to find reported photos, mark a report reviewed and remove a photo.

## App changes

- `lib/privatePhotos.ts`: API calls and types. State lives in the screens, not in the saved store.
- `lib/media.ts`: treat `/api/private-photos/` as a private path. Today it only adds credentials for `/api/media/`.
- `components/PrivatePhotoAlbum.tsx` (my album) and `components/MatchPrivatePhotos.tsx` (the match's photos and the share button).
- `profile/edit-profile.tsx`, `ProfileDetailsModal.tsx` (new optional `matchId`), `chat-thread.tsx`, `SafetyActions.tsx` (photo reports) and `store.ts` (pass the socket event on).
- `privacy-policy.tsx`: who can see private photos, that screenshots are possible, and that reported photos are kept for review.

## Tests

Integration tests on the real local PostgreSQL:

| Case | Expected |
|---|---|
| No login | 401 |
| Stranger; one-sided like; matched but not shared | 404 |
| Matched and shared | 200, same bytes, `no-store` |
| A shares with B: can A see B's photos? Can A's other match C see A's? | No to both |
| After stop sharing, unmatch, block, or owner suspended | 404 |
| Photo added after sharing | Visible to that match |
| 7th photo, including parallel uploads | 409, never more than 6 stored |
| Not an image, or over 5 MB | 400 / 413 |
| Delete or share using someone else's photo or match | Refused |
| Demo account | Works inside its own room; deleted with the room |
| Report, then the owner deletes | Hidden for all, bytes kept until reviewed, then purged |
| Socket events | Only the affected match is told |

Then type check, lint and web export, and a manual run in two browser sessions: upload, share, view, stop sharing while the photo is open.

## Before real members use it

1. **Someone must review reports.** Reports are only stored today; nobody is notified.
2. **Database size.** The worst case is 30 MB per member, about 3 GB for 100 members.
3. **Hidden location data.** The server does not strip photo metadata, so a file can still contain GPS coordinates. This already affects profile and chat photos and is planned separately (Phase 7).
4. **Age is self-declared.** The "Suspected underage user" report reason covers private photos too.

## Dependencies

This builds on migrations 014 to 016 and the member safety code, which are uncommitted on `codex/fix-demo-private-media`. Commit that work first so this feature gets its own clean change.

## How to tell if it is worth keeping

The app has no analytics, so use database counts: the share of matches where someone shares, whether those matches exchange more messages, and reports and blocks per shared album compared with other matches.

## Calls made here, not by the owner

Maximum of 6 and no minimum beyond 1; the album is shared whole, including later photos; the chat line announcing a share; keeping reported photos until reviewed.
