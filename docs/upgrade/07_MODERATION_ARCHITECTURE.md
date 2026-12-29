# UPG-07 — Content Moderation, Media Security & Admin Workflow Architecture

- **Phase:** `UPG-07 — Intelligent Safety and Content Moderation`
- **Branch:** `upgrade/07-safety-moderation`
- **Date:** 2026-12-28

---

## 1. Public Media Validation, Sanitization & Quarantine ([backend/safety/mediaModeration.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safety/mediaModeration.js))

All **unencrypted public images** (`POST /api/images` profile photos and `POST /api/media?purpose=story` story images) pass through `sanitizePublicImage()` before persistence:

1. **Magic-Byte Signature & Polyglot Rejection:** Validates actual file headers (`image/jpeg`, `image/png`, `image/webp`; optional GIF) and explicitly rejects `<svg>`, `<script>`, `<!doctype html>`, and malformed headers (`400`).
2. **Size & Dimension Caps:** Enforces `<= 5 MB` and `<= 12000×12000` pixels alongside existing per-user upload quotas (`50` profile images; `100` active ephemeral media / `250 MB`).
3. **Deterministic EXIF / Metadata Stripping:**
   - **JPEG:** Removes `APP1`–`APP15` (EXIF, GPS coordinates, XMP, ICC, camera serials) and `COM` segments while retaining valid `SOI`, `APP0` JFIF, decoding tables, `SOF*`, `SOS`, and `EOI`.
   - **PNG:** Strips all non-critical ancillary chunks (`eXIf`, `tEXt`, `zTXt`, `iTXt`, `tIME`, `pHYs`), retaining strictly `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`.
   - **WebP:** Strips `EXIF` and `XMP ` RIFF chunks and updates RIFF length & `VP8X` flags.
4. **Insecure Video Stories Disabled:** `VIDEO_STORIES_ENABLED` defaults to `false`; uploading video stories returns `403 video_stories_disabled` until an approved server-side transcoding and video moderation pipeline is verified.
5. **E2EE Attachments Untouched:** Encrypted chat photos (`purpose=chat&encrypted=1`, `application/octet-stream`) and encrypted voice notes (`/api/voice`) are **never** scanned or modified by public image sanitization.
6. **Quarantine Enforcement:** `images.moderation_status` and `ephemeral_media.moderation_status` default to `'approved'`. When a staff member sets an item to `'quarantined'` or `'removed'`, `GET /api/images/:id`, `GET /api/media/:id`, and `GET /api/stories` immediately exclude it (`404`).

---

## 2. Schema Additions ([027_safety_risk_and_moderation.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/027_safety_risk_and_moderation.sql))

Strictly additive (zero `DROP` statements):
- `safety_risk_signals`: TTL-expiring metadata risk signals.
- `content_moderation_items`: moderation queue for `profile_photo`, `profile_bio`, `story_image`, `reported_evidence` (`is_demo` isolated).
- `user_mutes`: per-member `mute`/`hide` pairs (excluded from discovery & story feeds).
- `safety_appeals`: member appeals for `account_status` or `moderation_item` (session-authenticated so suspended/banned members can appeal).
- Additive columns on `user_reports`: `severity`, `case_status`, `assigned_to`, `assigned_at`, `evidence_expires_at`, `evidence_purged_at`.
- Additive `moderation_status` column on `images` and `ephemeral_media`.

---

## 3. Extended Admin Dashboard (`backend/admin/` & `admin/src/`)

Extended the **existing** React + Vite admin dashboard (no second admin app):
- **Report Queue & Detail (`Reports.tsx`, `ReportDetail.tsx`):** Severity badges (`critical`/`high`/`medium`/`low`), case status (`open`/`in_review`/`escalated`/`closed`), `POST /api/admin/reports/:id/assign` claim/escalate action, explainable `risk_summary`, authorized `triage_summary` (strictly `human_review_required: true`, `autonomous_ban_allowed: false`), and admin-only `POST /api/admin/reports/:id/purge-evidence` (requires report closed + fresh TOTP step-up).
- **Moderation Queue (`GET /api/admin/moderation`, `POST /api/admin/moderation/:id/decision`):** Approve, quarantine, or remove flagged items with immediate public visibility enforcement and audit logging.
- **Appeals Queue (`GET /api/admin/appeals`, `POST /api/admin/appeals/:id/decide`):** Moderators may uphold appeals or overturn content quarantine; overturning an `account_status` suspension/ban strictly requires `admin` role + fresh TOTP step-up (`403 admin_required` for moderators) and writes `member_reinstated` + `appeal_decided` to append-only `audit_events`.
- **Member Search (`GET /api/admin/members/search`):** Excludes `is_demo = true`, strips credentials/coordinates, shows status, open report count, and active risk summary, and records `member_searched` in `audit_events`.

---

## 4. User-Side Safety Controls (`backend/safetyRoutes.js`, `mobile/`)

- **Block Management:** `GET /api/safety/blocks` & `DELETE /api/safety/blocks/:userId` wired into [privacy-account.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/profile/privacy-account.tsx).
- **Mute / Hide:** `GET/POST/DELETE /api/safety/mutes` wired into [SafetyActions.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/SafetyActions.tsx) and [privacy-account.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/profile/privacy-account.tsx); muted members are hidden from discovery and story feeds without notifying them.
- **Story Audience Control:** `privacy_settings.stories_matches_only` limits story feed and `/api/media/:id` access strictly to active matches + owner.
- **Appeals:** `GET/POST /api/safety/appeals` (`session` tier so suspended/banned accounts can submit appeals for human review).
- **On-Device Suspicious Link Warnings:** Local banner in [chat-thread.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/chat-thread.tsx) via [scamCheck.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/scamCheck.ts).
- **Truthful Verification Status:** [privacy-account.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/profile/privacy-account.tsx) clearly distinguishes email verification, self-declared age, and unconfigured external identity assurance with zero fake verified badges.
