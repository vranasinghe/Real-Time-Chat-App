# UPG-06 — AI Privacy, Consent & Security Model

- **Phase:** `UPG-06 — AI Communication and Profile Assistant`
- **Date:** 2026-12-28

---

## 1. End-to-End Encryption & Trust Boundaries

Dateza's 1-on-1 messages remain end-to-end encrypted (`X25519` + `HKDF-SHA256` + `ChaCha20-Poly1305`). `UPG-06` **never** weakens E2EE and **never** introduces server-side reading of encrypted chat histories:

| Flow | Decryption Location | Server Visibility | Explicit Consent Required? | Stored / Cached on Server? |
| --- | --- | --- | :---: | :---: |
| **Conversation Starters** | None (chat history never read) | Public profile fields & shared interests only (`toPublicProfile`, honoring `privacy_settings.show_city`) | N/A (public profile data only) | **No** (only aggregate counter) |
| **Smart Replies & Rewrites** | Client device (when replying to a received message) | Only the single user-selected text snippet, strictly after explicit consent | **Yes** (`consent_confirmed: true` enforced on server -> `400 consent_required`) | **No** (`Cache-Control: private, no-store`, zero DB/log storage) |
| **Message Translation** | Client device | Only the single user-selected message, strictly after explicit consent | **Yes** (`consent_confirmed: true` enforced on server -> `400 consent_required`) | **No** (displayed locally beneath preserved original message; `stored: false`) |
| **Profile Assistant** | N/A (member's own profile fields) | Member's own supplied bio/interests/metadata | User-initiated only | **No** (never auto-publishes; member must tap `Save Changes`) |
| **Photo Quality Check** | N/A (member's own chosen photo) | Transient in-memory buffer analysis + SHA-256 hash comparison against member's own `images` | User-initiated on photo selection | **No** (buffer discarded after check; only SHA-256 stored on actual upload) |

---

## 2. Prompt-Injection & Authority Controls

1. **Zero Autonomous Authority:** AI modules receive **no** database write handles for `messages`, `profiles`, `matches`, or `admin` actions. AI cannot send a message, edit a profile, suspend/ban an account, or query another member's private data.
2. **Input Defense (`detectPromptInjection`):** Blocks inputs attempting:
   - Instruction override (`ignore/disregard/bypass previous/system instructions`)
   - Secret extraction (`reveal/print system prompt, JWT_SECRET, DATABASE_URL, API key, tokens`)
   - Cross-user data access (`fetch/list another user's private messages / all users`)
   - Admin escalation (`ban/suspend/delete/promote account or grant admin role`)
   - Autonomous messaging (`automatically/silently send without confirmation`)
   - Role delimiter spoofing (`system: ... / assistant: ...`)
3. **Data Isolation (`buildSafePrompt`):** Escapes `</untrusted_user_data>` tags and wraps all user text inside `<untrusted_user_data>...</untrusted_user_data>` delimiters before passing to any external LLM adapter.
4. **Output Defense (`validateSuggestionList`):** Enforces strict JSON schema parsing, strips URLs/emails/phone numbers, drops any output matching secret/token patterns (`JWT_SECRET`, `Bearer ...`, `sk-...`, `postgresql://...`), and rejects outputs introducing ungrounded personal claims (employment, university/awards, relationship history not present in the member's declared facts).
5. **Graceful Failure Isolation:** Provider timeouts, 5xx errors, malformed outputs, or disabled feature flags return safe errors or clearly labeled `rule_based` fallbacks — ordinary E2EE chat and profile editing are never interrupted.

---

## 3. Non-Inferred Photo Policy

Deterministic photo quality checks ([backend/ai/photoQuality.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/photoQuality.js)) inspect **only** technical file properties (magic bytes, pixel dimensions, aspect ratio, SHA-256 duplication, and luminance gradient / compression density). The system **never** scores physical attractiveness and **never** infers age, ethnicity, gender, sexuality, emotion, or personality from photographs (`attributes_inferred: false`).

---

## 4. Credential & Cost Safety

- No external LLM credentials exist in `mobile/`, `admin/`, or Git.
- Paid external LLM APIs remain **disabled by default** (`AI_PROVIDER=rule_based`). Activating an external provider requires explicit owner deployment configuration (`AI_PROVIDER=openai_compatible`, `AI_PROVIDER_ENDPOINT`, `AI_PROVIDER_API_KEY`).
- Private plaintext is never cached in shared caches (`Cache-Control: private, no-store, max-age=0`).
- Aggregate observability (`ai_usage_events`) tracks capability, provider, mode, status, latency, char counts, and estimated cost only — zero private text.
