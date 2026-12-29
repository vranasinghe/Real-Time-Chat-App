// UPG-07: On-device suspicious link & scam warning detector.
// Runs 100% locally on decrypted messages on the user's device — ZERO server access to private chats.

export interface SuspiciousMessageCheck {
  suspicious: boolean;
  severity: "none" | "low" | "medium" | "high";
  reasons: string[];
}

const LOCAL_SCAM_RULES: { severity: "low" | "medium" | "high"; reason: string; re: RegExp }[] = [
  {
    severity: "medium",
    reason: "Contains a shortened or redirect link that hides its destination",
    re: /\b(?:https?:\/\/)?(?:bit\.ly|tinyurl\.com|t\.co|rb\.gy|cutt\.ly|is\.gd|shorturl\.at)\/\S+/i,
  },
  {
    severity: "high",
    reason: "Contains a raw IP-address web link",
    re: /https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/\S*)?/i,
  },
  {
    severity: "medium",
    reason: "Contains a punycode domain link that may impersonate another website",
    re: /https?:\/\/[^\s]*xn--[a-z0-9-]+/i,
  },
  {
    severity: "high",
    reason: "Mentions money transfers, gift cards, or crypto investment requests",
    re: /\b(send\s+(?:me\s+)?money|wire\s+transfer|western\s+union|gift\s*card|steam\s*card|usdt|binance\s+pay|crypto\s+(?:invest|trading|profit|wallet)|guaranteed\s+returns?|cashapp\s+me|send\s+btc)\b/i,
  },
  {
    severity: "high",
    reason: "Asks for verification codes, OTPs, or login credentials",
    re: /\b(send\s+(?:me\s+)?(?:the\s+)?(?:otp|verification\s+code|6[- ]digit\s+code)|verify\s+your\s+account\s+at|click\s+to\s+claim|urgent\s+bank\s+transfer)\b/i,
  },
  {
    severity: "low",
    reason: "Links immediately to an external messaging app (Telegram/WhatsApp)",
    re: /\b(?:https?:\/\/)?(?:t\.me|wa\.me|telegram\.me)\/[a-z0-9_+.-]+/i,
  },
  {
    severity: "medium",
    reason: "Mentions financial transfer or OTP requests in Sinhala/Tamil/Singlish",
    re: /(salli\s+(?:ewanna|danna|transfer)|otp\s+eka\s+ewanna|සල්ලි\s+එවන්න|பணம்\s+அனுப்ப)/i,
  },
];

export function detectSuspiciousMessage(text: string | null | undefined): SuspiciousMessageCheck {
  const input = typeof text === "string" ? text.trim() : "";
  if (!input) return { suspicious: false, severity: "none", reasons: [] };

  const matched = LOCAL_SCAM_RULES.filter((r) => r.re.test(input));
  if (matched.length === 0) return { suspicious: false, severity: "none", reasons: [] };

  const severity = matched.some((m) => m.severity === "high")
    ? "high"
    : matched.some((m) => m.severity === "medium")
    ? "medium"
    : "low";

  return {
    suspicious: true,
    severity,
    reasons: matched.map((m) => m.reason),
  };
}
