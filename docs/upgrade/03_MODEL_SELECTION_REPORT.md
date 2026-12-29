# UPG-03 — Model Selection, Personalization & Governance Report

- **Phase:** `UPG-03 — Recommendation Evaluation and Personalization`
- **Active Production Model:** **`content-v1`** (Deterministic Reciprocal Content-Based Heuristic)
- **Learned Personalization Status:** **Implemented & Evaluated Offline; Gated / INACTIVE in Production (`real_world_verified = false`)**
- **Optional Embeddings Status:** **NOT ACTIVATED (Evaluated & Deferred)**

---

## 1. Production Model Selection Decision

**Selected Active Model:** **`content-v1`** (registered as `status = 'active'` in `recommendation_models` via [023_recommendation_evaluation.sql](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/migrations/023_recommendation_evaluation.sql)).

### Rationale
1. **Verified Improvement Over Legacy Baselines:** Across all 4 baselines evaluated under identical hard safety constraints, `content-v1` consistently outperforms `recency-v0`, `common-interest-v0`, and `jaccard-v1` on Precision@5, Recall@5, NDCG@5, MRR, and mutual match rate with `0` safety violations and `0.139 ms` p95 scoring latency.
2. **Zero Cold-Start Fragility & Full Explainability:** Every recommendation carries deterministic, privacy-preserving `recommendation_reasons` derived strictly from mutually visible fields, requires zero behavioral training history, and cannot overfit sparse interaction noise.
3. **Real-Data Discipline:** Because zero authorized real-user interaction logs exist today, promoting `weight-tuned-v1`, `logreg-v1`, pairwise LTR, or collaborative filtering would rely solely on synthetic assumptions — violating §4.5 (Truthful Functionality) and §5 (activate personalization only when sufficient real data exists).

---

## 2. Personalization Candidates & Activation Gates ([backend/personalization.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/personalization.js))

All learned candidates optimize a **multi-objective utility** (`0.50 * NDCG@K + 0.35 * mutual_match_rate - 0.10 * exposure_gini - 1.00 * safety_negative_rate`) rather than raw swipe count/engagement, and are guarded by `checkPersonalizationEligibility()`:

| Model Family | Implemented Offline? | Minimum Real Users | Minimum Real Interactions | Minimum Mutual Matches | Min Matrix Density | Current Gate Status |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Preference-Weight Adjustment (`weight_tuned`)** | Yes (`fitConstrainedWeights`) | `200` | `1,000` | `50` | — | **BLOCKED (0 real users)** |
| **L2 Logistic Regression (`logistic_regression`)** | Yes (`trainLogisticScorer`) | `200` | `1,000` | `50` | — | **BLOCKED (0 real users)** |
| **Pairwise Learning-to-Rank (`ltr_pairwise`)** | Deferred until real data | `500` | `5,000` | `200` | — | **BLOCKED (insufficient data)** |
| **Collaborative Filtering (`collaborative_filtering`)** | Gated / Deferred | `1,000` | `10,000` | `400` | **`>= 0.005` (`0.5%`)** | **BLOCKED (density `0 < 0.005`)** |
| **Deep Learning / Neural Recommenders** | **Intentionally Rejected** | — | — | — | — | Not justified; adds operational/latency/explainability risk without data scale. |

---

## 3. Optional Profile Text Embeddings Assessment (§6)

**Decision: Do NOT activate embeddings or vector-search infrastructure in `UPG-03`.**

Documented in `EMBEDDING_POLICY` ([backend/personalization.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/personalization.js)):
- **Why Deferred:**
  1. Dateza's structured profile attributes (`interests`, `languages`, `relationship_intention`, `city`, `age`) already capture the primary content signals with near-zero latency (`< 0.2 ms`).
  2. No real labeled interaction dataset currently exists to measure whether bio embeddings provide statistically significant lift over `content-v1`.
  3. Candidate pools after SQL hard filtering are bounded at `<= 250` rows per request — far below the threshold (`>= 25,000` active eligible profiles) where ANN vector indexes (`pgvector` / Qdrant) become operationally justified.
- **Future Activation Prerequisites (If Re-Evaluated Later):**
  - Approved local pretrained multilingual encoder (e.g., `intfloat/multilingual-e5-small`) running locally with recorded `model_version`.
  - Input text strictly minimized to public `bio` and `interests` only; private `messages`, `swipe_message`, `email`, `birthdate`, and `private_photos` are strictly prohibited.
  - Must demonstrate statistically significant real-world temporal lift over `content-v1` with `0` safety violations before promotion.

---

## 4. Model Governance, Rollback & Drift Detection ([backend/modelGovernance.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/modelGovernance.js))

1. **Versioned Registry (`recommendation_models`):** Tracks `version`, `model_family`, `status` (`candidate`, `approved`, `active`, `rolled_back`, `archived`), `fallback_version` (defaults to `content-v1`), serialized `parameters`, `evaluation_metadata`, `approved_by`, and timestamps.
2. **Approval-Gated Promotion (`promoteModel`):** Transactional promotion is **refused (`promotion_blocked`)** unless:
   - An explicit `approver` identity is provided.
   - `evaluation_metadata.safety_violation_rate === 0`.
   - For any non-heuristic model family, `evaluation_metadata.real_world_verified === true` (synthetic-only models cannot be promoted).
   - A valid `fallback_version` is declared.
3. **Deterministic Fallback & Instant Rollback (`rollbackActiveModel`):** Marks the active model `rolled_back`, restores `content-v1` as `active` in one DB transaction, and `getActiveModel()` falls back cleanly to in-code `content-v1` if the registry is unreachable.
4. **Automated Drift Detection (`detectDrift` & `recommendation_drift_snapshots`):** Flags drift whenever:
   - `safety_violation_rate > 0`
   - Relative `mutual_match_rate` drops `> 20%` vs baseline
   - `safety_negative_rate` (block/unmatch) rises `> +0.02`
   - `exposure_gini > 0.70`
   - Mean compatibility score shifts `> 12` points
   - `latency_p95_ms > 150 ms`

---

## 5. Known Limitations

1. **Real-World Effectiveness Unverified:** All quantitative benchmark results in `UPG-03` come from the deterministic synthetic scenario (`data_source = "synthetic"`). Real-world CTR, match acceptance, and retention effects require live consenting telemetry after production deployment.
2. **Position Bias in Future Live Data:** Offline logging captures `rank_position` so future real evaluations can apply inverse propensity weighting (IPW) once sufficient impressions accumulate.
3. **Cold-Start Personalization:** Even after real data unlocks learned models in a future phase, brand-new users and candidates will continue to rely on `content-v1` until sufficient interactions accrue.
