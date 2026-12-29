// Pure, testable client helpers for UPG-06 AI communication & profile assistant.
// Never mutates original encrypted message bodies and never sends messages autonomously.

export type AiLanguage = "en" | "si" | "ta";
export type AiTone = "warm" | "playful" | "thoughtful" | "concise";
export type SmartReplyMode = "suggested_replies" | "grammar" | "friendly" | "formal" | "concise";
export type ProfileAssistAction = "draft_bio" | "improve_grammar" | "completeness" | "interest_suggestions";

export interface LocalTranslationEntry {
  messageId: string;
  originalText: string;
  translatedText: string;
  targetLanguage: AiLanguage;
  source: "llm" | "local_phrasebook";
  partial: boolean;
  notice?: string;
}

export interface PhotoQualityIssue {
  code: string;
  message: string;
}

export interface PhotoQualityResult {
  ok: boolean;
  method: "deterministic";
  format: string | null;
  bytes: number;
  sha256: string | null;
  dimensions: { width: number; height: number } | null;
  duplicate: boolean;
  blur_check: {
    status: "ok" | "likely_blurry" | "skipped";
    metric: number | null;
    threshold?: number;
    method: string;
  };
  issues: PhotoQualityIssue[];
  warnings: PhotoQualityIssue[];
  attributes_inferred: false;
}

export function formatAiSourceBadge(source: string | undefined, fallbackUsed?: boolean): string {
  if (source === "llm") return "AI-assisted";
  if (source === "local_phrasebook") return "Local phrasebook";
  if (source === "deterministic") return "Deterministic check";
  if (fallbackUsed) return "Rule-based fallback";
  return "Rule-based template";
}

/**
 * Applies a chosen suggestion strictly as an editable draft string (never sends).
 */
export function applyEditableDraft(suggestion: string, maxLength = 2000): string {
  return String(suggestion || "").trim().slice(0, maxLength);
}

/**
 * Adds or updates a local ephemeral translation entry without altering any stored message.
 */
export function upsertLocalTranslation(
  current: Record<string, LocalTranslationEntry>,
  entry: LocalTranslationEntry
): Record<string, LocalTranslationEntry> {
  return {
    ...current,
    [entry.messageId]: {
      ...entry,
      originalText: entry.originalText,
      translatedText: entry.translatedText,
    },
  };
}

export function removeLocalTranslation(
  current: Record<string, LocalTranslationEntry>,
  messageId: string
): Record<string, LocalTranslationEntry> {
  if (!(messageId in current)) return current;
  const next = { ...current };
  delete next[messageId];
  return next;
}

export function summarizePhotoQuality(result: PhotoQualityResult): {
  blocking: boolean;
  headline: string;
  messages: string[];
} {
  if (!result.ok && result.issues.length > 0) {
    return {
      blocking: true,
      headline: "Photo needs attention before upload",
      messages: result.issues.map((i) => i.message),
    };
  }
  if (result.warnings.length > 0) {
    return {
      blocking: false,
      headline: "Photo accepted with quality tips",
      messages: result.warnings.map((w) => w.message),
    };
  }
  const dims = result.dimensions ? ` (${result.dimensions.width}×${result.dimensions.height})` : "";
  return {
    blocking: false,
    headline: `Photo looks clear and ready${dims}`,
    messages: [],
  };
}
