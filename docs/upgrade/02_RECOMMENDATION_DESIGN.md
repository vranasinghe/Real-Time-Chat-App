# UPG-02 — Intelligent Reciprocal Recommendation Engine Design

- **Phase:** `UPG-02 — Intelligent Reciprocal Recommendation Engine`
- **Branch:** `upgrade/02-smart-recommendations`
- **Date:** 2026-12-28
- **Status:** Implemented & Verified

---

## 1. Baseline Finding Verification (Pre-UPG-02 State)

Before modifying code, we inspected `backend/profiles.js`, `mobile/components/SwipeDeck.tsx`, `mobile/components/ProfileDetailsModal.tsx`, and `mobile/app/(tabs)/explore.tsx` and verified:

1. **Match Score Formula:** `backend/profiles.js` previously computed `match_percent` inline in SQL as `LEAST((SELECT COUNT(*) FROM unnest(p.interests) ... ) * 20, 100)` — a raw shared-interest count multiplied by 20 with no Jaccard normalization, no reciprocal check, no language/intention/age/city preference alignment, and `0%` for cold-start users.
2. **Discovery Ordering:** `GET /api/profiles/discovery` ordered strictly by `ORDER BY p.is_online DESC, p.created_at DESC LIMIT $3`, letting online status and account recency completely dominate preference compatibility.
3. **Missing Reciprocal Enforcement:** Discovery checked the viewer's `looking_for`, `min_age`, and `max_age` against candidates, but did **not** enforce the candidate's `looking_for` or saved `user_preferences.min_age` / `max_age` against the viewer.
4. **Pagination & UI Gaps:** No cursor pagination existed; `SwipeDeck.tsx` hardcoded `"Online Now"` on every card regardless of `profile.is_online` and did not surface compatibility reasons, shared-interest highlights, or explicit loading/error states.

---

## 2. System Architecture

`UPG-02` replaces the baseline with a clean two-stage pipeline inside the existing `GET /api/profiles/discovery` and `GET /api/profiles/likes-you` endpoints (no duplicate discovery service):

```mermaid
flowchart TD
    A["Client Request: GET /api/profiles/discovery<br/>(limit, cursor, paginate, filter overrides)"] --> B["Auth + Eligibility Gate<br/>(authenticateToken, requireEligible)"]
    B --> C["Load Viewer Profile & Saved user_preferences<br/>Validate cursor & filter overrides"]
    C --> D["Stage 1: SQL Candidate Generation (Hard Constraints)<br/>- Adult 18+, active, verified, completed, discoverable<br/>- Demo room isolation (visibleTo)<br/>- Blocks & prior unmatches (canConnect)<br/>- Swiped & active matches excluded<br/>- Reciprocal gender/looking_for & min/max age<br/>- Viewer city, language, intention filters<br/>(Pool cap: 250 candidates)"]
    D --> E["Stage 2: Pure Reciprocal Scorer (content-v1)<br/>backend/recommendations.js<br/>- Jaccard interests (40%)<br/>- Relationship intention matrix (20%)<br/>- Shared language compatibility (15%)<br/>- Directional preference alignment (25%)<br/>- Geometric mean sqrt(score_A_B * score_B_A)<br/>- Bounded online (+0.03), cold-start (+0.02), daily jitter (±0.02)"]
    E --> F["Deterministic Sort + Base64URL Cursor Slice<br/>(rank_score DESC, compatibility_score DESC, created_at DESC, id ASC)"]
    F --> G["toPublicProfile() Whitelist Sanitization<br/>(Strips birthdate, email, private preferences, hidden city/online)"]
    G --> H["Response + Headers<br/>(Array default OR paginated envelope when paginate=1)"]
```

---

## 3. Hard Safety & Reciprocal Constraints (Stage 1)

Every hard constraint is enforced in SQL inside [backend/profiles.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/profiles.js#L86-L128) **before** scoring runs. A high compatibility score can **never** override any safety or mandatory compatibility constraint:

| Constraint Category | SQL Predicate | Reciprocal? |
| --- | --- | :---: |
| Self-exclusion | `p.id != $1` | — |
| Adult eligibility & account status | `eligibility.candidateSql("p")` (18+ UTC birthdate, `status='active'` or expired suspension, `deactivated_at IS NULL`, `profile_completed_at IS NOT NULL`, verified email when required) | Enforced on viewer (`requireEligible`) and candidate (`candidateSql`) |
| Demo-room isolation | `visibleTo("$1", "p")` (`p.is_demo = viewer.is_demo` and matching `demo_room_id`) | Yes |
| Blocks & previous unmatches | `canConnect("$1", "p.id")` (bidirectional `user_blocks` AND ended `matches`) | Yes |
| Discoverability privacy | `COALESCE((p.privacy_settings->>'discoverable')::boolean, true) = true` | Candidate privacy respected |
| Previous swipes | `p.id NOT IN (SELECT swipee_id FROM swipes WHERE swiper_id = $1)` | Viewer history |
| Active matches | `NOT EXISTS (SELECT 1 FROM matches am WHERE am.ended_at IS NULL AND ...)` | Bidirectional |
| Gender / partner-seeking | `($2 IS NULL OR p.gender = $2)` **AND** `(p.looking_for IS NULL OR p.looking_for = 'everyone' OR $9 IS NULL OR p.looking_for = $9)` | **Yes (Reciprocal)** |
| Age range preferences | Viewer `min_age`/`max_age` applied to candidate age **AND** candidate `cf.min_age`/`cf.max_age` applied to viewer age | **Yes (Reciprocal)** |
| Optional viewer filters | `lower(p.city) = lower($6)`, `$7 = ANY(p.languages)`, `p.relationship_intention = $8` | Viewer-selected |

---

## 4. Ranking, Diversity, Cold-Start & Cursor Pagination (Stage 2)

Implemented purely in [backend/recommendations.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendations.js) (see [02_SCORING_SPECIFICATION.md](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/docs/upgrade/02_SCORING_SPECIFICATION.md) for full math):

- **Candidate Pool Cap:** `CANDIDATE_POOL_CAP = 250` rows fetched from PostgreSQL per discovery request to keep latency bounded.
- **Online Status as Minor Signal:** `+0.03` max (`ONLINE_BONUS_MAX`), applied only when `is_online === true` and `privacy_settings.show_online_status !== false`. A strongly aligned offline match always outranks a weakly aligned online profile.
- **Cold-Start Handling:**
  - Missing optional signals (`interests`, `languages`, `relationship_intention`) return `null` and trigger clean weight renormalization (falling back to neutral `0.50` / `50` if zero signals exist).
  - Accounts created within the last 7 days receive a small `+0.02` exploration nudge (`COLD_START_BOOST`) and truthful fallback reason `"New profile matching your discovery filters"`.
- **Bounded Diversity:** Deterministic SHA-256 daily jitter in `[-0.02, +0.02]` keyed on `${viewerId}:${candidateId}:${YYYY-MM-DD}` prevents repeatedly surfacing the exact same tied subset across days while remaining 100% deterministic within a day so cursor pagination never skips or duplicates items. Disabled for demo rooms (`includeDiversity: !req.account.is_demo`).
- **Cursor Pagination:** Base64URL JSON cursor `{ v, s, c, t, id }` preserving full millisecond precision via `toEpochMs()` so `node-postgres` `Date` objects compare identically to ISO strings. Invalid or mismatched-version cursors fail fast with `400 invalid_cursor`.

---

## 5. Database Schema, Indexes & Real Query Plan Inspection

### 5.1 Additive Migration (`022_recommendation_indexes.sql`)

Created [backend/migrations/022_recommendation_indexes.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/022_recommendation_indexes.sql) with zero destructive DDL and zero duplication of `profiles`, `interests`, or `swipes`:

- **`recommendation_config` table:** Stores versioned scoring metadata (`version = 'content-v1'`, heuristic `weights` JSONB, `reciprocal_method = 'geometric'`, `online_bonus_max = 0.030`, `diversity_jitter_max = 0.020`, `active = true`) with strict `CHECK` constraints.
- **5 Justified Indexes:**
  1. `idx_profiles_discovery_eligible` — partial B-tree on `(gender, looking_for, created_at DESC) WHERE status = 'active' AND deactivated_at IS NULL AND profile_completed_at IS NOT NULL`.
  2. `idx_profiles_city_lower` — functional partial B-tree on `(lower(city)) WHERE city IS NOT NULL`.
  3. `idx_profiles_languages_gin` — GIN index on `profiles(languages)` for `ANY(p.languages)` lookups.
  4. `idx_profiles_intention` — partial B-tree on `(relationship_intention) WHERE relationship_intention IS NOT NULL`.
  5. `idx_user_blocks_blocked_blocker` — reverse composite B-tree on `user_blocks(blocked_id, blocker_id)` complementing the existing `(blocker_id, blocked_id)` primary key for bidirectional block checks.

### 5.2 Local PostgreSQL 18 `EXPLAIN (ANALYZE, BUFFERS)` Verification

Executed against a throwaway local PostgreSQL 18 instance seeded with 5,000 synthetic `profiles` rows (`ANALYZE`d; never touching any hosted database):

1. **Filtered Discovery (`gender='female'`, `looking_for='male'`, `city='Colombo'`, `language='si'`, `intention='long_term'`, age `22–35`):**
   - Planner selected **`BitmapAnd`** combining **`Bitmap Index Scan on idx_profiles_city_lower`** (`0.053 ms`) and **`Bitmap Index Scan on idx_profiles_intention`** (`0.059 ms`).
   - Returned `83` eligible candidates; total **Execution Time: `10.082 ms`** (`Planning Time: 1.512 ms`).
2. **Unfiltered Discovery (`gender='female'`, `looking_for='male'`, age `22–35`, `LIMIT 250`):**
   - Planner selected **`BitmapAnd`** on `idx_profiles_gender` + `idx_profiles_looking_for` with top-N heapsort (`Memory: 109kB`).
   - Returned `250` candidates out of `2,514` matching; total **Execution Time: `48.603 ms`**.
   - **Recorded Scale Observation (for `UPG-10`):** Because `eligibility.candidateSql("p")` allows `(status = 'active' OR (status = 'suspended' AND suspended_until <= now()))`, PostgreSQL does not match the `WHERE status = 'active'` partial predicate of `idx_profiles_discovery_eligible` during unfiltered scans; when scaling beyond ~50k active profiles in `UPG-10`, settling expired suspensions asynchronously in a background job will let `candidateSql` use `status = 'active'` directly and unlock index-only/ordered partial scans.

---

## 6. Frontend Integration (Web & Native Shared Codebase)

Preserved Dateza's dark-purple design identity (`#0E0720`, `#1B1035`, `#7C5CFF`, `#FF2E6E`) and extended existing screens consistently:

- **Types & Store ([mobile/lib/types.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/types.ts), [mobile/lib/store.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/store.ts)):** Added `compatibility_score`, `shared_interests`, `recommendation_reasons`, `recommendation_version`, plus `discoveryLoading`, `discoveryError`, `discoveryNextCursor`, `discoveryHasMore`, and cursor-backed `loadMoreDiscoveryProfiles()` with race guards (`connectionRevision`, `discoveryRequest`) and ID deduplication.
- **Discovery Deck ([mobile/components/SwipeDeck.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/SwipeDeck.tsx), [mobile/app/(tabs)/index.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/(tabs)/index.tsx)):**
  - Removed hardcoded `"Online Now"` pill (now rendered strictly when `profile.is_online === true`).
  - Added `{score}% Match` pill, up to 3 shared-interest highlight chips, and top recommendation reason line on cards.
  - Added dedicated loading spinner, retryable error view, and truthful empty state (never invents candidates when empty).
  - Auto-prefetches next page via `loadMoreDiscoveryProfiles()` when `<= 4` unseen cards remain.
- **Full Profile Modal ([mobile/components/ProfileDetailsModal.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/components/ProfileDetailsModal.tsx)):** Added `"Why Recommended"` panel displaying `{score}% Alignment`, bulleted `recommendation_reasons`, truthful heuristic footnote (`"Based on shared interests and mutual preference alignment."`), and starred (`★`) shared-interest chips.
- **Explore Screen ([mobile/app/(tabs)/explore.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/(tabs)/explore.tsx)):** Displays ranked recommendation cards with `{score}% Match` badge, top reason, shared-interest tags, `"Preferences & Filters"` trigger, inline notice/error/retry banner (replacing web-broken `Alert.alert`), honest empty state, and `"Load more recommendations"` cursor button.

---

## 7. Recovery & Rollback Strategy

- **Database Rollback Safety:** Migration `022_recommendation_indexes.sql` is 100% additive (`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`). Reverting application code to `UPG-01` continues working immediately with zero schema rollback required.
- **Forward Recovery:** If a future `content-v2` scoring formula changes rank scores, updating `RECOMMENDATION_VERSION` automatically invalidates old `content-v1` pagination cursors cleanly (`400 invalid_cursor`), prompting clients to refresh from page 1 instead of producing shifted pages.
