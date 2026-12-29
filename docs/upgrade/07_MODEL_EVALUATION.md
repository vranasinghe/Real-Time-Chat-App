# UPG-07 — Safety Rules & Classifier Evaluation Report

- **Phase:** `UPG-07 — Intelligent Safety and Content Moderation`
- **Dataset:** [backend/safety/evalDataset.json](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safety/evalDataset.json) (`upg-07-safety-eval-v1`)
- **Runner:** `npm --prefix backend run eval:safety` ([backend/scripts/run-safety-eval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/scripts/run-safety-eval.js))
- **Date:** 2026-12-28

---

## 1. Synthetic Scenario Rule-Verification Metrics

> **Important Scope Notice:** The metrics below evaluate deterministic rule correctness on curated synthetic scenarios ONLY. They do **not** claim real-world production fraud detection precision or recall.

### 1.1 Scam & Suspicious-Link Detector (`15` scenarios)

| Slice | Total | TP | FP | TN | FN | Precision | Recall | F1 | FPR | FNR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Overall** | `15` | `9` | `0` | `6` | `0` | `1.0000` | `1.0000` | `1.0000` | `0.0000` | `0.0000` |
| English (`en`) | `9` | `6` | `0` | `3` | `0` | `1.0000` | `1.0000` | `1.0000` | `0.0000` | `0.0000` |
| Sinhala (`si`) | `2` | `1` | `0` | `1` | `0` | `1.0000` | `1.0000` | `1.0000` | `0.0000` | `0.0000` |
| Tamil (`ta`) | `2` | `1` | `0` | `1` | `0` | `1.0000` | `1.0000` | `1.0000` | `0.0000` | `0.0000` |
| Singlish (`singlish`) | `2` | `1` | `0` | `1` | `0` | `1.0000` | `1.0000` | `1.0000` | `0.0000` | `0.0000` |

### 1.2 Behavior-Based Risk Engine (`6` scenarios)

| Scenario | Expected High Risk | Predicted High Risk | Score | Level | Result |
| --- | :---: | :---: | ---: | :---: | :---: |
| `legit-normal-member` | `false` | `false` | `0` | `low` | **PASS** |
| `legit-high-activity-swiper` (repeated swipe bursts only) | `false` | `false` | `30` | `elevated` | **PASS** (`0` high-risk FPs!) |
| `malicious-single-false-report` (single rate-limit + 1 reporter) | `false` | `false` | `15` | `low` | **PASS** |
| `expired-old-signals` (past `expires_at`) | `false` | `false` | `0` | `low` | **PASS** |
| `corroborated-scam-account` (3 distinct reporters + bio scam link) | `true` | `true` | `65` | `high` | **PASS** |
| `corroborated-bot-abuse` (swipe burst + 2 distinct reporters + rate limits) | `true` | `true` | `75` | `high` | **PASS** |

- **Overall Risk Engine Scenario Classification:** Precision `1.0000`, Recall `1.0000`, F1 `1.0000`, FPR `0.0000`, FNR `0.0000`.
- **Legitimate High-Activity False Positives:** `0` (enforced via per-type score cap on `swipe_rate_high <= 30`).

---

## 2. Supervised ML Classifier Decision (`DEFERRED / BLOCKED`)

Per `UPG-07 §3`, a supervised classifier (Logistic Regression, Random Forest, Gradient-Boosted Trees, or Isolation Forest) is **intentionally NOT trained** at this stage because:
1. No authorized, real-world, human-labeled production fraud/abuse dataset exists in this repository.
2. Manufacturing synthetic labels to train an ML classifier would produce meaningless accuracy claims and violate UPG-07 truthfulness rules.
3. The transparent rule-based baseline (`riskEngine.js` + `scamDetector.js`) remains the sole active scoring engine until sufficient real moderator-adjudicated labels (`audit_events` + `user_reports` outcomes + `safety_appeals` overturn outcomes) exist for temporally split offline evaluation.

---

## 3. Explicitly Unverified Real-World Dimensions

- **Live Production Precision / Recall / Overturn Rate:** **UNVERIFIED** (requires live moderator review outcomes over real traffic).
- **Regional Sinhala & Tamil Colloquial Scam Coverage:** **UNVERIFIED** (requires native-speaker & moderator review of real reported examples).
- **Anomaly Detection (Isolation Forest) Calibration:** **BLOCKED** until real baseline behavioral distributions exist.
