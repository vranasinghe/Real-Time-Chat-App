# UPG-06 — AI Communication & Profile Assistant Architecture

- **Phase:** `UPG-06 — AI Communication and Profile Assistant`
- **Branch:** `upgrade/06-ai-assistant`
- **Date:** 2026-12-28
- **Status:** Implemented & Verified (External paid LLM provider intentionally disabled by default until owner approval; rule-based & deterministic baselines active and transparently labeled)

---

## 1. Modular Backend Architecture (`backend/ai/`)

AI functionality is isolated behind cleanly separated modules rather than hardcoded to a single vendor:

| Module | Responsibility |
| --- | --- |
| [backend/ai/config.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/config.js) | Feature-level kill switches (`AI_ENABLED`, `AI_STARTERS_ENABLED`, `AI_SMART_REPLIES_ENABLED`, `AI_TRANSLATION_ENABLED`, `AI_PROFILE_ASSISTANT_ENABLED`, `AI_PHOTO_QUALITY_ENABLED`), input/output caps, timeouts (`AI_TIMEOUT_MS`), bounded retry count (`AI_MAX_RETRIES`), and per-user quotas (`AI_HOURLY_QUOTA`, `AI_DAILY_QUOTA`, `AI_STARTERS_HOURLY_QUOTA`). |
| [backend/ai/safety.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/safety.js) | Untrusted-input normalization, prompt-injection detection (`detectPromptInjection`), explicit `<untrusted_user_data>` prompt framing (`buildSafePrompt`), structured output validation (`validateSuggestionList`), URL/contact/secret stripping, and invented-fact detection (`findInventedFacts`). |
| [backend/ai/providers.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/providers.js) | Provider adapter interface: `RuleBasedAiProvider` (default — zero external calls, zero cost) and optional `OpenAiCompatibleProvider` (disabled unless `AI_PROVIDER=openai_compatible` + `AI_PROVIDER_ENDPOINT` + `AI_PROVIDER_API_KEY` are explicitly configured on the backend, with `AbortController` timeouts and controlled retries on 5xx/429/timeout only). |
| [backend/ai/capabilities.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/capabilities.js) | Core capability orchestration: `generateConversationStarters`, `generateSmartReplies` (replies + grammar/friendly/formal/concise rewrites), `translateMessage` (`en` / `si` / `ta` + code-mixed Singlish phrasebook baseline + optional LLM), and `assistProfileWriting` (bio drafting, grammar, completeness, interest suggestions). |
| [backend/ai/photoQuality.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/photoQuality.js) | Pure deterministic photo inspection: magic-byte format validation (JPEG/PNG/WebP), header resolution parser (`IHDR`, `SOF0`/`SOF2`, `VP8`/`VP8L`/`VP8X`), SHA-256 duplicate detection against the member's own `images`, and deterministic sharpness check (PNG luminance gradient via `zlib.inflateSync` on `IDAT`; bits-per-pixel compression-density proxy for JPEG/WebP). Zero attractiveness scoring or personal-trait inference. |
| [backend/ai/telemetry.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/telemetry.js) | Aggregate-only usage logging into `ai_usage_events` (zero private text!), per-user hourly/daily quota enforcement, and admin metrics aggregation (`GET /api/admin/ai-metrics`). |
| [backend/ai/routes.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/routes.js) | Express routers mounted at `/api/ai` and `/api/ai/photo-quality` (mounted before the global `100kb` JSON limit to support 8 MB base64 images). |

---

## 2. REST API Contract & Authorization Tiers

| Endpoint | Auth Policy | Behavior & Safety Guarantees |
| --- | :---: | --- |
| `GET /api/ai/status` | `session` | Returns active feature flags, `provider_mode` (`rule_based` vs `external_llm`), supported languages/tones, remaining quota, and privacy flags. Never returns credentials or endpoints. |
| `POST /api/ai/starters` | `eligible` | Requires active match membership (`findMatch`) and eligible partner (`isEligibleMember`). Uses ONLY public profile fields (`toPublicProfile`, respecting `privacy_settings.show_city`) and shared interests — never reads private chat history. Returns 3 editable suggestions labeled `source: "rule_based"` or `"llm"`. |
| `POST /api/ai/smart-replies` | `eligible` | Modes: `suggested_replies`, `grammar`, `friendly`, `formal`, `concise`. Requires `consent_confirmed === true` (`400 consent_required`). Blocks prompt injection (`400 prompt_injection_blocked`). Returns editable drafts only (`stored: false`, `editable_draft_only: true`). |
| `POST /api/ai/translate` | `eligible` | Target languages: `en`, `si`, `ta` (others `400 unsupported_language`). Requires `consent_confirmed === true` (`400 consent_required`). Uses local verified phrasebook / Singlish glossary when no external LLM is configured, or fails honestly with `503 translation_provider_not_configured` for arbitrary free-text. Never mutates stored messages. |
| `POST /api/ai/profile-assist` | `session` | Actions: `draft_bio`, `improve_grammar`, `completeness`, `interest_suggestions`. Strictly grounded in member-provided fields; never invents employer, location, achievements, or history; never auto-publishes (`auto_published: false`). |
| `POST /api/ai/photo-quality` | `adult` | Deterministic checks for format, minimum resolution (`>= 400×400`), extreme aspect ratio, blur/low-detail, and SHA-256 duplicate uploads (`images.sha256`). Returns `attributes_inferred: false`. |
| `GET /api/admin/ai-metrics` | `admin` | Staff-only (`requireDashboard`, `requireStaff`, `requireAdmin`) aggregate request counts, injection blocks, failure counts, avg/p95 latency, and total estimated cost over a rolling hour window. |

---

## 3. Database Schema ([026_ai_assistant_and_photo_quality.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/026_ai_assistant_and_photo_quality.sql))

Strictly additive (zero `DROP` statements, passes `dbSafety.test.js`):
- `ai_usage_events`: aggregate operational metrics only (`user_id` with `ON DELETE SET NULL`, `capability`, `provider`, `mode`, `status`, `latency_ms`, `input_chars`, `output_chars`, `estimated_cost_usd`, `created_at`). Contains zero text columns for prompts, bios, messages, or responses.
- `images.sha256` (`VARCHAR(64)`) + partial index `idx_images_owner_sha256(owner_id, sha256)` populated on every `POST /api/images` upload to support deterministic duplicate detection.

---

## 4. Client Integration (`mobile/`)

- [mobile/lib/aiHelpers.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/aiHelpers.ts) & [mobile/lib/ai.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/ai.ts): Typed client and pure helpers (zero credentials in client bundle; transparent source badges).
- [ConversationStarters.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/ConversationStarters.tsx): Integrated in empty chat threads and via the composer Sparkles toggle in [chat-thread.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/chat-thread.tsx). Tone/language chips, regenerate button, tapping inserts an editable draft (never auto-sends).
- [SmartReplyModal.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/SmartReplyModal.tsx): Triggered from Message Action Sheet (`"AI reply ideas"` / `"Rewrite with AI"`) or composer Sparkles button when typing a draft. Enforces explicit consent notice before transmitting selected text; inserts into editable composer only.
- [TranslateModal.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/TranslateModal.tsx): Triggered from Message Action Sheet (`"Translate message"`). Enforces explicit consent; displays translation locally beneath the preserved original message with dismiss button and honest partial/source notice.
- [ProfileAssistantCard.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/ProfileAssistantCard.tsx): Integrated into [edit-profile.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/profile/edit-profile.tsx) alongside deterministic pre-upload `checkPhotoQuality` feedback.
