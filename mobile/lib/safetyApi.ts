// Typed client for UPG-07 user-side safety controls: block list/unblock, mutes, and appeals.

import { apiJson } from "./api";

export interface BlockedMember {
  user_id: string;
  name: string | null;
  created_at: string;
}

export interface MutedMember {
  user_id: string;
  name: string | null;
  kind: "mute" | "hide";
  created_at: string;
}

export interface SafetyAppeal {
  id: string;
  target_type: "account_status" | "moderation_item";
  target_id: string | null;
  reason: string;
  status: "open" | "upheld" | "overturned";
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export const listBlockedMembers = () =>
  apiJson<{ blocks: BlockedMember[] }>("/api/safety/blocks", { method: "GET", retry: true });

export const unblockMember = (userId: string) =>
  apiJson<{ unblocked: true; user_id: string }>(`/api/safety/blocks/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });

export const listMutedMembers = () =>
  apiJson<{ mutes: MutedMember[] }>("/api/safety/mutes", { method: "GET", retry: true });

export const unmuteMember = (userId: string) =>
  apiJson<{ unmuted: true; user_id: string }>(`/api/safety/mutes/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });

export const listMyAppeals = () =>
  apiJson<{ appeals: SafetyAppeal[] }>("/api/safety/appeals", { method: "GET", retry: true });

export const submitAppeal = (params: {
  target_type: "account_status" | "moderation_item";
  target_id?: string;
  reason: string;
}) =>
  apiJson<SafetyAppeal>("/api/safety/appeals", {
    method: "POST",
    body: JSON.stringify(params),
  });
