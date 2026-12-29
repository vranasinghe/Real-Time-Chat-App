# UPG-03 — Recommendation Metrics & Reproducible Benchmark Results

- **Phase:** `UPG-03 — Recommendation Evaluation and Personalization`
- **Reproducible Command:** `npm --prefix backend run eval:recommendations` ([run-rec-eval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/scripts/run-rec-eval.js))
- **Data Source:** **`synthetic`** (`seed = 20261228`, 96 eligible synthetic profiles + 8 safety-trap profiles, 6,432 chronological events: 3,859 train / 1,285 validation / 1,286 test; `leakage_check.ok = true`)
- **Real-World Effectiveness:** **`UNVERIFIED`** *(synthetic evaluation proves expected system logic and relative baseline behavior ONLY; it does NOT establish real-world user preference accuracy).*

---

## 1. Metric Definitions ([backend/recommendationEval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/recommendationEval.js))

| # | Metric | Formula / Definition | Target Direction |
| :---: | --- | --- | :---: |
| 1 | **Precision@K** | Fraction of top-K ranked candidates with binary relevance `grade >= 1` (`like`, `super`, `mutual_match`, excluding `block`/`unmatch`). | Higher |
| 2 | **Recall@K** | Fraction of a viewer's relevant eligible candidates appearing within top-K. | Higher |
| 3 | **NDCG@K** | Normalized Discounted Cumulative Gain using graded relevance (`3, 2, 1, 0`) with $\text{DCG@K} = \sum_{i=1}^{K} \frac{2^{\text{rel}_i} - 1}{\log_2(i + 1)}$. | Higher |
| 4 | **MRR** | Mean Reciprocal Rank of the first relevant candidate: $\frac{1}{|Q|} \sum_{q} \frac{1}{\text{rank}_q}$. | Higher |
| 5 | **Candidate Coverage** | Fraction of the eligible candidate catalog exposed in at least one viewer's top-K. | Higher |
| 6 | **Exposure Concentration** | **Gini coefficient** ($[0,1]$, lower = fairer distribution) and **Top-10% share** of total top-K impressions. | Lower (avoid popularity collapse) |
| 7 | **Cold-Start Coverage** | Fraction of eligible new accounts (`< 7 days` old) receiving top-K exposure. | Higher |
| 8 | **Mutual Match Rate** | Fraction of top-K slots resulting in a non-regretted `mutual_match`. | Higher |
| 9 | **Safety Constraint Violation Rate** | Count & fraction of returned candidates violating any hard safety/eligibility/reciprocal rule (blocked, underage, suspended, deactivated, incomplete, demo, reciprocal mismatch). | **Must equal `0`** |
| 10 | **Recommendation Latency** | In-process scoring & sorting latency (`mean`, `p50`, `p95` ms via `perf_hooks.performance.now()`). | Lower (`p95 < 150 ms`) |

---

## 2. Reproducible Synthetic Baseline Comparison (Held-Out Test Split, `K = 5`)

> [!IMPORTANT]
> All values below were produced directly by running `npm --prefix backend run eval:recommendations` on the deterministic synthetic benchmark (`data_source = "synthetic"`, `evaluated_queries = 95`, `eligible_catalog_size = 96`, `real_world_verified = false`). No numbers are fabricated or projected onto real users.

| Model | Family | Precision@5 | Recall@5 | NDCG@5 | MRR | Coverage | Exposure Gini | Top-10% Share | Cold-Start Cov. | Mutual Match Rate | Safety Violations | Mean / p95 Latency (ms) |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A: `recency-v0`** | Online + Recency (Pre-UPG-02) | `0.5593` | `0.8044` | `0.6072` | `0.7445` | `0.9583` | `0.3564` | `0.2171` | `1.0000` | `0.2259` | **`0`** | `0.0948 / 0.0178` |
| **B: `common-interest-v0`** | Legacy `count * 20` | `0.6267` | `0.8963` | `0.9273` | `0.9640` | `0.9896` | `0.2707` | `0.1908` | `1.0000` | `0.3048` | **`0`** | `0.0116 / 0.0223` |
| **C: `jaccard-v1`** | Pure Jaccard Interests | `0.6456` | `0.9202` | `0.9522` | `0.9842` | `0.9896` | `0.2554` | `0.1886` | `1.0000` | `0.3092` | **`0`** | `0.0151 / 0.0277` |
| **D: `content-v1` *(Active)*** | UPG-02 Reciprocal Geometric | **`0.6667`** | **`0.9406`** | `0.9660` | `0.9895` | `0.9896` | `0.2794` | `0.2061` | `1.0000` | **`0.3114`** | **`0`** | `0.0663 / 0.1390` |
| *Exp: `weight-tuned-v1` (Gated)* | Constrained Simplex Tuning | `0.6646` | `0.9370` | `0.9673` | `0.9825` | `0.9896` | `0.2794` | `0.2061` | `1.0000` | `0.3114` | **`0`** | `0.0258 / 0.0442` |
| *Exp: `logreg-v1` (Gated)* | L2 Logistic Regression | `0.6646` | `0.9384` | **`0.9748`** | **`0.9921`** | **`1.0000`** | `0.2633` | `0.2039` | `1.0000` | `0.3114` | **`0`** | `0.0175 / 0.0307` |

---

## 3. Observations from Synthetic Verification

1. **Zero Safety Violations:** All 4 baselines and both offline personalization experiments produced **`0`** safety violations across all 95 evaluated queries despite 8 deliberate safety-trap profiles (`underage`, `suspended`, `deactivated`, `incomplete`, `demo`, `reciprocal_gender`, `reciprocal_age`, `blocked`) present in the pool.
2. **Clear Progression Over Legacy Baselines:** On the synthetic preference benchmark, `content-v1` outperforms pre-UPG-02 `recency-v0` on every ranking quality dimension (`+0.3588` NDCG@5, `+0.2450` MRR, `+0.1074` Precision@5, `+0.0855` mutual match rate) while reducing exposure concentration (`Gini 0.3564 -> 0.2794`) and maintaining `100%` cold-start coverage and sub-millisecond p95 latency (`0.139 ms`).
3. **Why Learned Models Remain Gated:** While `logreg-v1` showed slightly higher synthetic NDCG@5 (`0.9748` vs `0.9660`), its gains are measured strictly on synthetic latent preferences (where logistic regression can fit the synthetic generator's feature ratios). Real-world user behavior is unverified, so learned models are strictly withheld until real-data sufficiency gates pass.

---

## 4. Real-World Evaluation Table

| Environment | `data_source` | Real Users | Real Interactions | Real Mutual Matches | Evaluation Status |
| --- | :---: | :---: | :---: | :---: | :---: |
| Local / Repository | `"real"` | `0` | `0` | `0` | **`UNVERIFIED`** (no authorized real-user dataset present) |
