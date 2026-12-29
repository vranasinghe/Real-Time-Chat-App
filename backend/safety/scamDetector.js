// UPG-07: Explainable, low-risk scam and suspicious-link pattern detector.
//
// STRICT SCOPE:
//  - Public profile content (public bios)
//  - User-reported evidence (opened with reporter's explicit key)
//  - Explicitly consented content
//  - Mirrored on-device in mobile/lib/scamCheck.ts for client-side decrypted message warnings
// NEVER runs on unshared E2EE private chat messages on the server.

const SCAM_RULES = [
  {
    id: "shortened_or_redirect_url",
    severity: "medium",
    weight: 35,
    category: "scam",
    reason: "Contains a shortened or redirect link often used to obscure destinations",
    re: /\b(?:https?:\/\/)?(?:bit\.ly|tinyurl\.com|t\.co|rb\.gy|cutt\.ly|is\.gd|shorturl\.at)\/\S+/i,
  },
  {
    id: "raw_ip_url",
    severity: "high",
    weight: 45,
    category: "scam",
    reason: "Contains a raw IP-address web link",
    re: /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/\S*)?/i,
  },
  {
    id: "punycode_link",
    severity: "medium",
    weight: 35,
    category: "scam",
    reason: "Contains a punycode internationalized link that may impersonate another domain",
    re: /https?:\/\/[^\s]*xn--[a-z0-9-]+/i,
  },
  {
    id: "financial_or_crypto_solicitation",
    severity: "high",
    weight: 45,
    category: "scam",
    reason: "Mentions financial transfer, gift cards, or cryptocurrency investment solicitation",
    re: /\b(send\s+(?:me\s+)?money|wire\s+transfer|western\s+union|gift\s*card|steam\s*card|usdt|binance\s+pay|crypto\s+(?:invest|trading|profit|wallet)|guaranteed\s+returns?|cashapp\s+me|send\s+btc)\b/i,
  },
  {
    id: "credential_or_otp_phishing",
    severity: "high",
    weight: 50,
    category: "scam",
    reason: "Requests account verification codes, OTPs, or login credentials",
    re: /\b(send\s+(?:me\s+)?(?:the\s+)?(?:otp|verification\s+code|6[- ]digit\s+code)|verify\s+your\s+account\s+at|click\s+to\s+claim|urgent\s+bank\s+transfer)\b/i,
  },
  {
    id: "off_platform_contact_lure",
    severity: "low",
    weight: 20,
    category: "scam",
    reason: "Directs immediately to an external messaging link (Telegram/WhatsApp)",
    re: /\b(?:https?:\/\/)?(?:t\.me|wa\.me|telegram\.me)\/[a-z0-9_+.-]+/i,
  },
  {
    id: "sinhala_tamil_singlish_money_lure",
    severity: "medium",
    weight: 40,
    category: "scam",
    reason: "Contains Sinhala/Tamil/Singlish financial transfer or OTP solicitation cues",
    re: /(salli\s+(?:ewanna|danna|transfer)|otp\s+eka\s+ewanna|සල්ලි\s+එවන්න|பணம்\s+அனுப்ப)/i,
  },
];

/**
 * Pure deterministic content scanner for suspicious links & scam cues.
 */
function analyzeTextForScam(text) {
  const input = typeof text === "string" ? text.trim() : "";
  if (!input) {
    return {
      suspicious: false,
      severity: "none",
      score: 0,
      matched_rules: [],
      reasons: [],
      suggested_category: null,
    };
  }

  const matched = SCAM_RULES.filter((rule) => rule.re.test(input));
  if (matched.length === 0) {
    return {
      suspicious: false,
      severity: "none",
      score: 0,
      matched_rules: [],
      reasons: [],
      suggested_category: null,
    };
  }

  const score = Math.min(100, matched.reduce((sum, r) => sum + r.weight, 0));
  const severity =
    score >= 45 || matched.some((m) => m.severity === "high")
      ? "high"
      : score >= 25 || matched.some((m) => m.severity === "medium")
      ? "medium"
      : "low";

  return {
    suspicious: true,
    severity,
    score,
    matched_rules: matched.map((m) => m.id),
    reasons: matched.map((m) => m.reason),
    suggested_category: matched[0].category,
  };
}

module.exports = {
  SCAM_RULES,
  analyzeTextForScam,
};
