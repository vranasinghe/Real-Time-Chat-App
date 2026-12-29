# UPG-02 — Scoring Specification (`content-v1`)

- **Phase:** `UPG-02 — Intelligent Reciprocal Recommendation Engine`
- **Version Identifier:** `content-v1`
- **Implementation:** [backend/recommendations.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendations.js)
- **Configuration Metadata Table:** `recommendation_config` ([022_recommendation_indexes.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/022_recommendation_indexes.sql))

---

## 1. Nature of the Score (Truthfulness Disclaimer)

`compatibility_score` is an **explainable, heuristic profile-alignment score** bounded strictly to the integer range `[0, 100]`.

- The initial weights are **documented engineering heuristics**, not learned probabilities.
- `compatibility_score` must **never** be presented to members or stakeholders as a predicted relationship success probability, romance likelihood, or ML accuracy metric.
- Hard safety, eligibility, block, unmatch, swipe-exclusion, demo-isolation, and mandatory reciprocal preference constraints are enforced **before** scoring in SQL (`backend/profiles.js`). No score can ever override a hard constraint.

---

## 2. Feature Normalization & Pure Signal Functions

All signal functions in [backend/recommendations.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendations.js) are pure, deterministic, database-free, and safe against empty, missing, duplicate, or invalid values.

### 2.1 Interest Alignment (`weight = 0.40`)

- **Normalization (`normalizeInterests`):**
  - Accepts any array; ignores non-strings and blank strings.
  - Collapses internal whitespace, trims ends, deduplicates case-insensitively (`key = clean.toLowerCase()`), and preserves clean display casing for `shared_interests`.
- **Formula (`jaccardSimilarity`):**

$$
S_{\text{int}}(A, B) = \frac{|I_A \cap I_B|}{|I_A \cup I_B|} \in [0, 1]
$$

- **Missing-data handling:** If $|I_A| = 0$ or $|I_B| = 0$, returns `null` so the `0.40` weight is redistributed cleanly across remaining available signals instead of unfairly penalizing cold-start profiles.

### 2.2 Relationship Intention Alignment (`weight = 0.20`)

- **Allowed domain (`INTENTIONS`):** `long_term`, `short_term`, `friendship`, `figuring_out`. Unknown or missing values normalize to `null` (weight renormalized).
- **Symmetric Pairwise Matrix (`INTENTION_MATRIX`):**

| Viewer \ Candidate | `long_term` | `short_term` | `friendship` | `figuring_out` |
| --- | :---: | :---: | :---: | :---: |
| **`long_term`** | `1.00` | `0.20` | `0.30` | `0.65` |
| **`short_term`** | `0.20` | `1.00` | `0.50` | `0.65` |
| **`friendship`** | `0.30` | `0.50` | `1.00` | `0.55` |
| **`figuring_out`** | `0.65` | `0.65` | `0.55` | `1.00` |

### 2.3 Shared Language Compatibility (`weight = 0.15`)

- **Allowed domain (`LANGUAGES`):** ISO-639-1 codes `si`, `ta`, `en`, `hi`, `fr`, `es`, `ar` (deduplicated, case-insensitive; invalid entries ignored).
- **Formula (`languageCompatibility`):**
  - If either side has no languages recorded: returns `null` (weight renormalized).
  - If $|L_A \cap L_B| = 0$: returns `0.0`.
  - Otherwise, sharing at least one conversational language provides a strong base (`0.65`) plus Jaccard overlap bonus:

$$
S_{\text{lang}}(A, B) = \min\!\left(1,\; 0.65 + 0.35 \cdot \frac{|L_A \cap L_B|}{|L_A \cup L_B|}\right) \in [0.65, 1.0]
$$

### 2.4 Directional Preference Alignment (`weight = 0.25`)

Computes how well `candidate` fits `viewer`'s non-overlapping preference signals **without double-counting** interests, relationship intention, or languages (`directionalPreferenceAlignment(viewer, candidate)`):

1. **Age Fit / Proximity (sub-weight `0.50`):**
   - When `viewer` specifies `min_age` or `max_age` (`lo = min_age ?? 18`, `hi = max_age ?? 99`):
     - Inside `[lo, hi]`: peaks at the range midpoint `mid = (lo + hi) / 2` with gentle taper (`[0.75, 1.00]`):
       $$1 - \min\!\left(1, \frac{|a_c - \text{mid}|}{\max(1, (\text{hi} - \text{lo})/2)}\right) \cdot 0.25$$
     - Outside `[lo, hi]` (soft fallback if called outside SQL hard filter): $\max(0, 0.40 - 0.08 \cdot \text{dist})$.
   - When `viewer` has no explicit age range and both ages are known: gentle proximity $\max(0.25,\; 1 - \min(|a_v - a_c|, 20) / 28)$.
2. **City / Locality Fit (sub-weight `0.35`):**
   - Compares `viewer.preferences.city || viewer.city` against `candidate.city` **only when** `candidate.privacy_settings.show_city !== false`.
   - Exact case-insensitive match: `1.00`; different city: `0.35`.
3. **Gender-Seeking Explicit Fit (sub-weight `0.15`):**
   - Mandatory gender-seeking compatibility is already enforced in SQL. Within eligible pairs: exact target gender match `1.00`; `"everyone"` `0.85`; mismatch `0.00`.

Available sub-signals are combined by weighted mean over their active sub-weights; if none are available, returns `null`.

---

## 3. Directional Score & Weight Renormalization

For direction $u \to v$, let $\mathcal{K}$ be the subset of the four top-level signals that returned a non-null score:

| Signal | Base Heuristic Weight | Double-Counted? |
| --- | :---: | :---: |
| `interests` (Jaccard) | `0.40` | No |
| `relationship_intention` | `0.20` | No |
| `languages` | `0.15` | No |
| `preference_alignment` (age, visible city, seeking) | `0.25` | No |
| **Total (all signals present)** | **`1.00`** | — |

$$
\text{score}(u \to v) =
\begin{cases}
0.50 & \text{if } \mathcal{K} = \emptyset \text{ (neutral cold-start baseline)} \\[6pt]
\operatorname{clamp}_{[0,1]}\!\left(\dfrac{\sum_{k \in \mathcal{K}} w_k \cdot s_k(u, v)}{\sum_{k \in \mathcal{K}} w_k}\right) & \text{otherwise}
\end{cases}
$$

---

## 4. Reciprocal Combination Method Evaluation

Both directions are computed independently:
- `score_A_B = directionalScore(viewer, candidate)`
- `score_B_A = directionalScore(candidate, viewer)`

Three candidate combination methods are implemented in `combineReciprocal(scoreAB, scoreBA, method)` and evaluated against product scenarios:

| Product Scenario | `score_A_B` | `score_B_A` | Arithmetic Mean $\frac{a+b}{2}$ | **Geometric Mean $\sqrt{a \cdot b}$ (Selected)** | Minimum $\min(a, b)$ | Assessment |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| 1. Strong mutual fit | `0.90` | `0.90` | `0.900` (`90`) | **`0.900` (`90`)** | `0.900` (`90`) | All three agree on balanced high matches. |
| 2. Lopsided one-sided match | `0.95` | `0.10` | `0.525` (`53`) | **`0.308` (`31`)** | `0.100` (`10`) | Arithmetic mean inflates a bad one-sided match above 50; geometric mean strongly penalizes it. |
| 3. Asymmetric good vs. symmetric mediocre | `0.90` vs `0.50` (`0.50` vs `0.50`) | `0.50` (`0.50`) | `0.700` vs `0.500` | **`0.671` (`67`) vs `0.500` (`50`)** | `0.500` vs `0.500` | Minimum collapses `(0.90, 0.50)` and `(0.50, 0.50)` into an identical tie; geometric mean differentiates them smoothly. |
| 4. Zero fit on one side | `0.85` | `0.00` | `0.425` (`43`) | **`0.000` (`0`)** | `0.000` (`0`) | Geometric mean and minimum both collapse zero-sided matches to `0`, preventing false positives. |
| 5. Cold-start (both sparse) | `0.50` | `0.50` | `0.500` (`50`) | **`0.500` (`50`)** | `0.500` (`50`) | Neutral midpoint with no fabricated precision. |

**Selected Method:** **Geometric Mean** (`sqrt(score_A_B * score_B_A)`), persisted in `recommendation_config.reciprocal_method = 'geometric'`.
- Strongly penalizes one-sided mismatches (unlike arithmetic mean).
- Preserves smooth gradient and differentiability when both sides have nonzero alignment (unlike raw minimum).

---

## 5. Final Displayed Score & Ranking Score

### 5.1 Displayed `compatibility_score` (and backward-compatible `match_percent`)

$$
\text{compatibility\_score} = \operatorname{clamp}_{[0, 100]}\!\left(\operatorname{round}\!\left(100 \cdot \sqrt{\text{score}_{A\to B} \cdot \text{score}_{B\to A}}\right)\right)
$$

### 5.2 Minor Ranking Signals (`rank_score`)

To avoid stale feeds and cold-start starvation **without ever letting activity override compatibility**, `rank_score` adds three strictly bounded adjustments to the reciprocal score:

| Signal | Formula / Condition | Bound | Privacy / Anti-Dominance Rule |
| --- | --- | :---: | --- |
| **Online bonus** | `candidate.is_online === true` AND `candidate.privacy_settings.show_online_status !== false` | `+0.030` (`+3` pts max) | Never outweighs a >3% compatibility advantage; suppressed if user hides online status. |
| **Cold-start exploration nudge** | Account age `< 7 days` (`COLD_START_WINDOW_MS`) | `+0.020` (`+2` pts max) | Gives new profiles fair initial discovery exposure without displacing strong matches. |
| **Bounded daily diversity jitter** | Deterministic SHA-256 of `${viewerId}:${candidateId}:${YYYY-MM-DD}` mapped to `[-0.02, +0.02]` | `±0.020` (`±2` pts max) | Rotates near-tied candidates once per UTC day while keeping intra-day cursor pagination 100% deterministic. Disabled for demo rooms (`includeDiversity: !is_demo`). |

`rank_score` is rounded to 6 decimal places in `[0.000000, 1.100000]`.

### 5.3 Deterministic Sort & Tie-Breaking (`compareRanked`)

Candidates are ordered strictly by the total order tuple:
1. `rank_score DESC`
2. `compatibility_score DESC`
3. `created_at DESC` (full epoch milliseconds preserved via `toEpochMs()`)
4. `id ASC` (lexicographical tie-breaker guaranteeing uniqueness)

---

## 6. Privacy-Preserving Explanation Rules (`buildReasons`)

`recommendation_reasons` (up to 3 human-readable bullets) are generated **exclusively from mutually visible public fields**:
- Shared interests (`"You share interests in photography, hiking, and coffee"` — up to 3 items).
- Aligned relationship intention (`"You're both looking for a long-term relationship"` or `"Your relationship preferences align"` when `intentionScore >= 0.65`).
- Shared languages (`"You share a preferred language (English)"` / `"You share preferred languages (English and Sinhala)"`).
- Shared visible city (`"Both based in Colombo"`) — **suppressed** whenever `candidate.privacy_settings.show_city === false`.
- Cold-start / sparse fallback (`"New profile matching your discovery filters"` or `"Matches your discovery preferences"`).

Private preference rows (`user_preferences.min_age`, `max_age`, `city`, `language`, `relationship_intention`) are **never** referenced in `recommendation_reasons` or returned in any API payload.
