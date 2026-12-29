// Pure, independently testable encrypted offline outbox & tombstone-safe message merge helpers (UPG-04).
//
// Security invariant:
//   Live persisted outbox items MUST already be E2EE ciphertext (`encrypted: true`).
//   Unencrypted drafts or plaintext bodies are NEVER accepted into durable outbox storage.

import type { Message, MessageStatus } from "./types";

export interface OutboxEntry {
  client_id: string;
  match_id: string;
  sender_id: string;
  body: string; // E2EE ciphertext envelope
  encrypted: true;
  kind: "text" | "image" | "voice" | "location";
  media_id?: string | null;
  voice_note_id?: string | null;
  voice_duration_ms?: number | null;
  reply_to_message_id?: number | null;
  created_at: string;
  status: Exclude<MessageStatus, "sent">; // "pending" | "sending" | "failed"
  attempts: number;
  last_error?: string | null;
}

/** Validates and inserts an encrypted entry into the durable outbox without duplicates. */
export function enqueueEncryptedOutbox(queue: OutboxEntry[], entry: Omit<OutboxEntry, "attempts">): OutboxEntry[] {
  if (!entry.encrypted) {
    throw new Error("Refusing to persist unencrypted message in offline outbox.");
  }
  if (!entry.client_id || !entry.match_id || !entry.sender_id || !entry.body) {
    throw new Error("Invalid outbox entry.");
  }
  if (queue.some((q) => q.client_id === entry.client_id)) {
    return queue;
  }
  return [...queue, { ...entry, attempts: 0 }];
}

export function updateOutboxStatus(
  queue: OutboxEntry[],
  clientId: string,
  status: Exclude<MessageStatus, "sent">,
  error?: string | null
): OutboxEntry[] {
  return queue.map((q) =>
    q.client_id === clientId
      ? {
          ...q,
          status,
          attempts: status === "sending" ? q.attempts + 1 : q.attempts,
          last_error: error !== undefined ? error : q.last_error,
        }
      : q
  );
}

export function markOutboxDelivered(queue: OutboxEntry[], clientId: string): OutboxEntry[] {
  return queue.filter((q) => q.client_id !== clientId);
}

/**
 * Returns the next deliverable entries in strict per-thread FIFO order.
 * If a thread already has an item in `sending`, later items in that same thread wait
 * so message order is preserved across reconnects.
 */
export function selectNextDeliverable(queue: OutboxEntry[], includeFailed = false): OutboxEntry[] {
  const sorted = [...queue].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const blockedMatches = new Set<string>();
  const picked: OutboxEntry[] = [];

  for (const item of sorted) {
    if (item.status === "sending") {
      blockedMatches.add(item.match_id);
      continue;
    }
    if (blockedMatches.has(item.match_id)) continue;
    if (item.status === "pending" || (includeFailed && item.status === "failed")) {
      picked.push(item);
      blockedMatches.add(item.match_id);
    }
  }
  return picked;
}

/**
 * Merges an incoming message copy with an existing local copy safely:
 *   - Confirmed server IDs always win over optimistic local IDs.
 *   - Deletion tombstones are irreversible: a stale non-deleted copy NEVER resurrects a deleted message.
 *   - Higher `edit_version` always wins over stale edits (out-of-order delivery safety).
 */
export function mergeMessageSafely(existing: Message, incoming: Message, myId?: string): Message {
  const existingIsServer = typeof existing.id === "number";
  const incomingIsServer = typeof incoming.id === "number";
  if (existingIsServer && !incomingIsServer) return existing;

  // Irreversible tombstone protection
  if (existing.deleted_at) {
    return {
      ...existing,
      id: incomingIsServer ? incoming.id : existing.id,
      body: "",
      encrypted: false,
      media_id: null,
      pinned_at: null,
      pinned_by: null,
      reactions: [],
    };
  }
  if (incoming.deleted_at) {
    return {
      ...existing,
      ...incoming,
      body: "",
      encrypted: false,
      media_id: null,
      pinned_at: null,
      pinned_by: null,
      reactions: [],
      status: incoming.sender_id === myId ? "sent" : undefined,
    };
  }

  // Prevent stale out-of-order edit versions from overwriting newer edits
  const oldVer = existing.edit_version ?? 0;
  const newVer = incoming.edit_version ?? 0;
  if (existingIsServer && incomingIsServer && newVer < oldVer) {
    return {
      ...existing,
      reactions: incoming.reactions ?? existing.reactions,
      pinned_at: incoming.pinned_at !== undefined ? incoming.pinned_at : existing.pinned_at,
      pinned_by: incoming.pinned_by !== undefined ? incoming.pinned_by : existing.pinned_by,
    };
  }

  return {
    ...existing,
    ...incoming,
    reactions: incoming.reactions ?? existing.reactions,
    status: incoming.sender_id === myId ? incoming.status ?? "sent" : undefined,
  };
}
