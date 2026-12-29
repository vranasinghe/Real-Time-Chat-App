# UPG-03 — Recommendation Evaluation Protocol

- **Phase:** `UPG-03 — Recommendation Evaluation and Personalization`
- **Branch:** `upgrade/03-recommendation-eval`
- **Date:** 2026-12-28
- **Status:** Implemented & Verified (Real-World Effectiveness: **UNVERIFIED** pending authorized real interaction data)

---

## 1. Consent-Aware Minimal Event Collection

Implemented in [backend/recommendationEvents.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendationEvents.js) and [023_recommendation_evaluation.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/023_recommendation_evaluation.sql).

### 1.1 Schema (`recommendation_events`, `schema_version = "1"`)

| Field | Type / Constraint | Purpose |
| --- | --- | --- |
| `schema_version` | `VARCHAR(16)` (`"1"`) | Versioned event schema for backward-compatible evolution. |
| `event_key` | `VARCHAR(128)`, `UNIQUE(actor_id, event_key)` | Per-actor idempotency key preventing duplicate storage on retries/re-renders. |
| `actor_id` | `VARCHAR(255)` FK -> `profiles(id) ON DELETE CASCADE` | Acting member ID. |
| `candidate_id` | `VARCHAR(255)` FK -> `profiles(id) ON DELETE CASCADE` | Recommended candidate ID. |
| `event_type` | Enum: `impression`, `like`, `pass`, `super`, `mutual_match`, `block`, `unmatch` | Minimal interaction lifecycle metadata. |
| `recommendation_version` | `VARCHAR(32)` (e.g., `content-v1`) | Exact ranker version that produced the candidate. |
| `rank_position` | `INTEGER` (`0..500`, nullable) | Zero-indexed display rank for position-bias & exposure auditing. |
| `compatibility_score` | `INTEGER` (`0..100`, nullable) | Displayed alignment score at impression/action time. |
| `data_source` | Enum: `'real'`, `'demo'`, `'synthetic'` | Hard isolation between real member events, live demo rooms, and synthetic tests. |
| `expires_at` | `TIMESTAMPTZ` | Configurable retention horizon (`RECOMMENDATION_EVENT_RETENTION_DAYS`, default `90` days, clamped `7..365`). |

### 1.2 Privacy, Consent & Security Invariants

1. **Zero Private Chat Content:** `validateClientEventBatch()` explicitly rejects any payload containing `message`, `body`, `chat_text`, or `plaintext` (`400 invalid_event`). Server outcome hooks in `swipes.js` and `safetyRoutes.js` never read or store message text or E2EE envelopes.
2. **Authoritative Outcome Separation:** `POST /api/profiles/recommendation-events` (`eligible` tier, rate-limited `120/min`) accepts **only** `impression` events from clients. Outcome events (`like`, `pass`, `super`, `mutual_match`, `block`, `unmatch`) are written exclusively by server-side transaction hooks in [backend/swipes.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/swipes.js) and [backend/safetyRoutes.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safetyRoutes.js) so clients cannot spoof outcomes.
3. **Member Consent Control:** Governed by `privacy_settings.recommendation_personalization` (configurable in `PATCH /api/account/privacy` and the **Privacy & Account** mobile/web screen [privacy-account.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/profile/privacy-account.tsx)). When disabled (`false`), neither client impressions nor server outcome events are recorded.
4. **Retention & Account Deletion Integration:**
   - Periodic background job in [backend/index.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/index.js) calls `purgeExpiredRecommendationEvents()` to delete rows past `expires_at`.
   - Final account deletion in `accountLifecycle.purgeExpiredDeletions()` deletes all `recommendation_events` where `actor_id = $1 OR candidate_id = $1`.
   - `GET /api/account/export` includes the member's own `recommendation_events` metadata (`event_type`, `recommendation_version`, `rank_position`, `compatibility_score`, `data_source`, `created_at`) while stripping `candidate_id` so other members' identifiers are never disclosed.

---

## 2. Evaluation Datasets & Separation Rules

| Dataset Type | `data_source` Tag | Purpose | May Activate Production Model? |
| --- | :---: | --- | :---: |
| **Synthetic Benchmark** | `"synthetic"` | Deterministic functional/logic verification of ranking pipelines, safety filtering, metrics, and leakage controls (`seed = 20261228`, 96 eligible profiles + 8 safety traps, 6,432 chronological events). | **NO** (strictly blocked by `checkPersonalizationEligibility` & `validatePromotionCandidate`). |
| **Demo Room Events** | `"demo"` | Isolated sandbox telemetry for demo personas. Excluded from all real evaluation/training queries (`WHERE data_source = 'real'`). | **NO**. |
| **Authorized Real Member Events** | `"real"` | Offline temporal evaluation and sufficiency-gated personalization experiments once real consenting traffic exists. | **Only** when all real-data sufficiency gates, `safety_violation_rate === 0`, temporal validation, and explicit owner approval pass. |

**Current Real-Data Status:** No authorized real-user production interaction dataset exists in this repository. Therefore, **real-world effectiveness is explicitly recorded as `UNVERIFIED`**.

---

## 3. Temporal Split & Zero-Leakage Controls

Implemented in `temporalSplit()` and `verifyNoTemporalLeakage()` ([backend/recommendationEval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendationEval.js)):

1. **Chronological Ordering:** All interactions are sorted strictly ascending by `created_at` and partitioned into **60% Train / 20% Validation / 20% Test**.
2. **No Future Leakage:** `verifyNoTemporalLeakage()` asserts $\max(\text{train}.t) \le \min(\text{val}.t) \le \max(\text{val}.t) \le \min(\text{test}.t)$.
3. **No Pair Leakage:** Any `(actor_id, candidate_id)` pair present in `train` is removed from `validation` and `test`; any pair in `validation` is removed from `test`.
4. **Exposure-Aware Evaluation:** For each evaluated viewer in the test window, candidate ranking is evaluated **only** over candidates actually shown/eligible in that viewer's observed pool — preventing unobserved-candidate bias.
5. **Identical Hard Eligibility Constraints:** Every baseline and experimental ranker receives candidates filtered by the exact same `filterEligibleCandidates()` predicate (matching `backend/profiles.js` SQL rules) and is independently audited by `checkPairEligibility()` after ranking.

---

## 4. Relevance Label Construction

Implemented in `buildRelevanceMap()` ([backend/recommendationEval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendationEval.js)):

| Outcome Event(s) | Graded Relevance (NDCG@K) | Binary Relevant (P@K, R@K, MRR) | Mutual Match Flag | Safety Negative Flag |
| --- | :---: | :---: | :---: | :---: |
| `mutual_match` (no subsequent block/unmatch) | **`3`** | Yes | `true` | `false` |
| `super` | **`2`** | Yes | `false` | `false` |
| `like` | **`1`** | Yes | `false` | `false` |
| `pass` / `impression` only | **`0`** | No | `false` | `false` |
| `block` or `unmatch` *(overrides earlier positive)* | **`-1`** *(clamped to `0` in DCG)* | No | `false` | **`true`** |

Safety-negative outcomes (`block` / `unmatch`) always override any prior `like` or `mutual_match` for the pair, ensuring ranking objectives never reward matches that led to unsafe or regretted connections.
