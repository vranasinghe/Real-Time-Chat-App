# UPG-07 — Behavioral Risk Engine & Scam Detection Design

- **Phase:** `UPG-07 — Intelligent Safety and Content Moderation`
- **Branch:** `upgrade/07-safety-moderation`
- **Date:** 2026-12-28
- **Core Modules:** [backend/safety/riskEngine.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safety/riskEngine.js), [backend/safety/scamDetector.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safety/scamDetector.js), [mobile/lib/scamCheck.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/scamCheck.ts)

---

## 1. Behavior-Based Risk Engine Principles

1. **Permitted Metadata Only:** Signals are derived exclusively from operational metadata (`swipe_rate_high`, `repeated_reports`, `excessive_registrations`, `rate_limit_violations`, `unusual_invite_or_notify`, `suspicious_public_content`). Unshared E2EE private chat messages are **never** inspected on the server.
2. **Advisory Only (No Proof of Malice, No Autonomous Bans):** Every output includes `advisory_only: true` and an explicit notice reminding staff that metadata signals are review indicators, never proof of malicious intent. No automated ban is ever triggered from risk scores.
3. **Explainable Reasons:** `evaluateRiskSignals()` aggregates active signals by type and outputs human-readable reasons (e.g., `"Reported by 2 distinct members within 30 days (1×, weight 35)"`).
4. **Legitimate High-Activity & Report-Abuse Protections:**
   - **Per-type score caps** (`swipe_rate_high` capped at `30`, `rate_limit_violations` capped at `30`) guarantee that a legitimate high-activity member swiping rapidly alone can never reach the `high` risk threshold (`>= 60`) without independent corroboration.
   - **Distinct-reporter gating:** `maybeRecordRepeatedReports()` counts `COUNT(DISTINCT reporter_id)` over a 30-day window (default threshold `>= 2`), preventing a single malicious actor from inflating a target's risk score through duplicate or spam reports.
5. **Configurable Thresholds & Automatic Expiration (TTL):**
   - Env-configurable thresholds (`RISK_SWIPE_HOURLY_THRESHOLD=120`, `RISK_DISTINCT_REPORTERS_THRESHOLD=2`, `RISK_RATE_LIMIT_THRESHOLD=5`) and TTLs (`72h` for swipe bursts/rate limits, `336h` for public content flags, `720h` for repeated reports).
   - Expired signals are excluded during `computeAccountRisk()` and purged periodically by `cleanupExpiredRiskSignals()` in `backend/index.js`.

---

## 2. Scoped Scam & Suspicious-Link Detection

Pattern detection ([backend/safety/scamDetector.js](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/backend/safety/scamDetector.js)) detects:
- Shortened/redirect links (`bit.ly`, `tinyurl.com`, `t.co`, `rb.gy`, `cutt.ly`, `is.gd`, `shorturl.at`)
- Raw IP-address links (`http://198.51.100.x/...`)
- Punycode homograph links (`xn--...`)
- Financial/crypto/gift-card solicitation (`USDT`, `wire transfer`, `gift card`, `guaranteed returns`, etc.)
- Credential/OTP phishing (`send me the 6-digit code`, `verify your account at`, etc.)
- Immediate off-platform redirect lures (`t.me/...`, `wa.me/...`)
- Sinhala, Tamil, and Singlish financial/OTP solicitation cues (`salli ewanna`, `otp eka ewanna`, `සල්ලි එවන්න`, `பணம் அனுப்ப`)

### Strict Privacy Scope
- **Public Profile Bios:** Scanned on save (`POST /api/auth/complete-setup`); flagged bios are queued into `content_moderation_items` (`status = 'pending'`) for human review without auto-banning.
- **User-Reported Evidence:** Scanned ONLY on messages explicitly reported and opened with the reporter's single-message key (`POST /api/safety/reports`) to assist moderator triage.
- **Encrypted 1-on-1 Chat (On-Device Only):** Mirrored locally in [mobile/lib/scamCheck.ts](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/lib/scamCheck.ts) and evaluated in [mobile/app/chat-thread.tsx](file:///c:/Users/LENOVO/OneDrive/Desktop/Real-Time-Chat-App/mobile/app/chat-thread.tsx) **after client-side decryption**. Displays an inline safety tip + `"Report message"` shortcut with zero server visibility.
