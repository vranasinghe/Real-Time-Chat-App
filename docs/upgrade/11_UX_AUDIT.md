# UPG-11 — Cross-Platform User Experience & Performance Audit

- **Phase:** `UPG-11` (Cross-Platform QA and UX Optimization)
- **Branch:** `upgrade/11-cross-platform-qa`
- **Design Identity Preserved:** Deep-purple dark theme (`#0E0720` background, `#1B1035` surface, `#7C5CFF` primary, `#FF2E6E` / `#FF4D6D` destructive/like accents, Space Grotesk display + Inter UI typography) preserved across all audited screens.

---

## 1. End-to-End Screen & User Journey Review

| Journey / Screen | Key Files Inspected | Findings & Verification Status |
| --- | --- | --- |
| **Registration & Login** | `mobile/app/auth/create-account.tsx`, `sign-in.tsx`, `forgot-password.tsx`, `reset-password.tsx` | Form validation, explicit policy consent, generic error messages, keyboard Tab focus verified (`INPUT` active element) in Chrome across `375x812`, `768x1024`, and `1440x900`. |
| **Email Verification** | `mobile/app/auth/verify-code.tsx`, `backend/accountSecurity.js` | 6-digit code flow, 60s resend cooldown, honest hiding when mail provider is disabled (`/api/auth/config`). |
| **Onboarding & Profile Setup** | `mobile/app/profile-setup/*`, `mobile/app/profile/edit-profile.tsx` | Server-enforced eligibility guard redirects incomplete members cleanly; `ProfileAssistantCard` never auto-publishes drafts. |
| **Discovery & Matching** | `mobile/app/(tabs)/index.tsx`, `explore.tsx`, `likes.tsx`, `SwipeDeck.tsx` | Explainable compatibility reasons & shared interests displayed; empty/loading/error states handled; no fabricated recommendations when pool is empty. |
| **Chat List & Real-Time Thread** | `mobile/app/(tabs)/chat.tsx`, `mobile/app/chat-thread.tsx` | Non-functional Groups filter removed (UPG-04); local decrypted search clearly scoped; replies, reactions, edits, tombstones, pins, typing indicators, offline encrypted outbox retry banner all verified. **Optimized in UPG-11:** replaced whole-store subscription in `chat.tsx` with narrow Zustand selectors + `useMemo`; added `maxToRenderPerBatch`, `updateCellsBatchingPeriod`, and `removeClippedSubviews` to inverted `FlatList` in `chat-thread.tsx`. |
| **Encrypted Voice Messages** | `mobile/components/VoiceRecorderBar.tsx`, `VoiceMessagePlayer.tsx` | Real recording, duration limits, cancel/preview/send, E2EE client encryption before upload, waveform playback & error states verified. |
| **AI Assistants & Translation** | `ConversationStarters.tsx`, `SmartReplyModal.tsx`, `TranslateModal.tsx`, `ProfileAssistantCard.tsx` | Explicit consent gate before external processing; editable drafts only (never auto-sends); original message text always preserved alongside local translation; rule-based fallback transparently badged. |
| **WebRTC Audio & Video Calling** | `mobile/app/call/audio.tsx`, `video.tsx`, `IncomingCallOverlay.tsx` | Hardcoded "Elena" sample screens removed in UPG-09; real DTLS-SRTP web calling enabled ONLY on Web (`isCallingSupported()`), safely hidden & redirected on unverified native iOS/Android. |
| **Notifications Center & Prefs** | `mobile/app/notifications.tsx`, `mobile/app/profile/notifications.tsx` | Server-backed cursor pagination, unread badges, mark read / mark all read, filter pills, loading/error/retry/empty states, Web Push / device registration. **Optimized in UPG-11:** upgraded unbounded `ScrollView` list to virtualized `FlatList` (`windowSize={7}`, `initialNumToRender={15}`, `maxToRenderPerBatch={10}`) honoring reduced motion. |
| **Privacy, Blocking, Reporting & Deletion** | `mobile/app/profile/privacy-account.tsx`, `SafetyActions.tsx` | Truthful non-conflated verification display, calling privacy toggles (`allow_calls`, `call_relay_only`), block/mute management, user appeals, JSON data export, logout-all, deactivate, and password-confirmed deletion request all verified. |
| **Admin Moderation Dashboard** | `admin/src/App.tsx`, `Reports.tsx`, `ReportDetail.tsx`, `AccountForm.tsx` | Role-gated staff auth + TOTP step-up, moderation queue, severity triage, assignment, appeals, audit trail, evidence retention controls; clean TypeScript/Vite build (`210ms`). |
| **Live Demo Isolation** | `mobile/app/live-demo.tsx`, `backend/demo.js` | Demo accounts explicitly labeled (`Demo` badge), isolated into expiring `demo_rooms`, excluded from real discovery, recommendations, and admin reports. |

---

## 2. Mobile Optimization Actions Completed

1. **List Virtualization (`notifications.tsx` & `chat-thread.tsx`):**
   - Converted `mobile/app/notifications.tsx` from an unvirtualized `ScrollView` + `.map()` to a virtualized `FlatList` (`initialNumToRender={15}`, `maxToRenderPerBatch={10}`, `windowSize={7}`, `removeClippedSubviews={Platform.OS !== "web"}`).
   - Tuned `mobile/app/chat-thread.tsx` inverted `FlatList` (`initialNumToRender={20}`, `maxToRenderPerBatch={15}`, `updateCellsBatchingPeriod={40}`, `windowSize={9}`, `removeClippedSubviews={Platform.OS !== "web"}`) for large threads.
2. **Re-render Reduction (`mobile/app/(tabs)/chat.tsx`):**
   - Replaced full-store subscription (`useAppStore()`) with granular selectors (`matches`, `messages`, `typingByMatch`, `user`, `fetchMatches`) and wrapped derived conversation sorting/deduplication in `useMemo`, preventing `Chats` from recomputing on unrelated discovery/story/profile updates.
3. **Lightweight On-Device Footprint:**
   - Zero heavy local ML/LLM weights bundled in mobile JavaScript bundles; AI features use lightweight deterministic rule baselines or explicit-consent server adapters so low-end mobile devices incur zero memory/battery penalty.
4. **Foreground / Background Recovery:**
   - `AppState` `"active"` listener in `mobile/app/_layout.tsx` triggers `resumeConnection()`, reconnecting Socket.IO, refreshing matches/stories/open thread, flushing encrypted offline outbox entries, and re-syncing active calls via `/api/calls/active`.
