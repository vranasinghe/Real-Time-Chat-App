import type { AccountEvent, Outcome } from "./api";

export const REASONS: Record<string, string> = {
  harassment: "Harassment",
  scam: "Scam",
  impersonation: "Impersonation",
  inappropriate: "Inappropriate content",
  underage: "May be under 18",
  other: "Other",
};

export const OUTCOMES: Record<Outcome, string> = { no_action: "No action needed", action_taken: "Action taken" };

export const ACCOUNT_EVENTS: Record<AccountEvent, string> = {
  member_suspended: "Suspended",
  member_banned: "Banned",
  member_reinstated: "Reinstated",
};

const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export const when = (iso: string) => format.format(new Date(iso));

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86400], ["hour", 3600], ["minute", 60]];

/** "3 days ago". Anything over a month old gets its date. */
export function ago(iso: string) {
  const seconds = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (seconds > 30 * 86400) return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
  const step = STEPS.find(([, size]) => seconds >= size);
  return step ? relative.format(-Math.floor(seconds / step[1]), step[0]) : "just now";
}
