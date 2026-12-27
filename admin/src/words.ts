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
