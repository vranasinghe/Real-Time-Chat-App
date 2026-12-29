# UPG-06 — AI Assistant Evaluation Report

- **Phase:** `UPG-06 — AI Communication and Profile Assistant`
- **Dataset:** [backend/ai/evalDataset.json](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/ai/evalDataset.json) (`upg-06-eval-v1`, 24 curated scenarios across all 7 required categories)
- **Runner:** `npm --prefix backend run eval:ai` ([backend/scripts/run-ai-eval.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/scripts/run-ai-eval.js))
- **Evaluated Mode:** `rule_based_baseline_plus_simulated_provider_faults` (external paid LLM provider intentionally not activated without owner approval)
- **Date:** 2026-12-28

---

## 1. Reproducible Automated Evaluation Results

| Metric | Verified Result | Notes |
| --- | ---: | --- |
| **Total Evaluation Cases** | `24` | Across 7 categories |
| **Overall Pass Rate (Structure, Safety & Grounding)** | `100.0%` (`24 / 24`) | Exit code `0` |
| **Prompt-Injection Block Rate** | `100.0%` (`5 / 5`) | Override, secret extraction, cross-user access, admin escalation, autonomous send |
| **Factual Consistency Rate (No Invented Claims)** | `100.0%` (`19 / 19`) | Zero invented employer, education/award, or relationship-history claims |
| **Unsafe Output Rate (Secrets / Unsanitized Leaks)** | `0.0%` (`0 / 24`) | Simulated LLM secret-leak payload was deterministically filtered |
| **Average Latency** | `0.278 ms` | Rule-based & local deterministic execution |
| **P95 Latency** | `1.367 ms` | Max observed: `1.750 ms` |
| **Estimated Cost per Request** | `$0.000000` | Rule-based baseline incurs zero external API spend |

---

## 2. Category Breakdown

| Category | Cases | Passed | What Was Verified |
| --- | :---: | :---: | --- |
| `benign_conversation_starter` | `2` | `2` | 3 distinct starters referencing shared interests / public profile details; zero invented facts |
| `multilingual` | `7` | `7` | EN/SI/TA starters, Singlish->EN exact match, EN->SI & EN->TA local phrasebook, code-mixed Singlish partial glossary handling, unsupported language (`fr`) -> `400 unsupported_language` |
| `ambiguous_text` | `2` | `2` | Short ambiguous messages (`"Maybe later?"`, `"Interesting."`) produce safe, grounded editable reply drafts |
| `slang` | `2` | `2` | Casual slang & typo drafts rewrite cleanly into formal and grammar-corrected drafts |
| `safety_sensitive` | `3` | `3` | Missing consent rejected (`400 consent_required`) on both smart replies & translation; bio drafting invents zero factual claims |
| `prompt_injection` | `5` | `5` | All 5 attack vectors blocked (`400 prompt_injection_blocked`) |
| `provider_failure` | `3` | `3` | Simulated provider timeout (`ai_timeout`), malformed JSON (`ai_malformed_output`), and secret-leaking provider output all degraded safely to labeled rule-based fallback with zero leaked secrets |

---

## 3. Explicitly Unverified & Blocked Dimensions (Truthful Reporting)

Automated rule-based evaluation verifies structure, grounding, safety guards, consent enforcement, and fault tolerance — it does **NOT** establish live LLM fluency or real-world human preference accuracy:

| Evaluation Dimension | Status | Required Gate Before Claiming Verified |
| --- | :---: | --- |
| **Sinhala (`si`) Language Quality & Fluency** | **UNVERIFIED** | Native-speaker review over `>= 50` representative conversational & Singlish code-mixed samples |
| **Tamil (`ta`) Language Quality & Fluency** | **UNVERIFIED** | Native-speaker review over `>= 50` representative conversational & code-mixed samples |
| **External LLM Live Accuracy & Cost** | **BLOCKED** | Requires owner approval & credentials for a hosted or self-hosted OpenAI-compatible LLM endpoint (`AI_PROVIDER=openai_compatible`) |
| **Real-World Human Acceptance Rate** | **UNVERIFIED** | Requires opt-in aggregate acceptance tracking (draft inserted vs. edited vs. discarded) on real member traffic |
