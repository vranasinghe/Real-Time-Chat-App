// Local-only decrypted message search (UPG-04 §8).
//
// Runs 100% on the member's device against messages already downloaded into memory/store
// that the device can legitimately decrypt. Never sends search queries or plaintext to the server.

import type { Match, Message, Profile } from "./types";

export interface LocalSearchResult {
  matchId: string;
  partnerName: string;
  partnerAvatar?: string;
  messageId: string | number;
  senderId: string;
  createdAt: string;
  snippet: string;
  decryptedText: string;
}

export interface LocalSearchOutput {
  scope: "downloaded_local_only";
  searchedMessageCount: number;
  lockedSkippedCount: number;
  results: LocalSearchResult[];
}

function buildSnippet(text: string, queryLower: string, radius = 48): string {
  const idx = text.toLowerCase().indexOf(queryLower);
  if (idx < 0) return text.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + queryLower.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

export function searchLocalMessages(
  rawQuery: string,
  matches: Match[],
  messages: Message[],
  readMessageFn: (msg: Message, partner?: Profile) => string | null,
  { matchIdFilter, limit = 50 }: { matchIdFilter?: string; limit?: number } = {}
): LocalSearchOutput {
  const query = rawQuery.trim().toLowerCase();
  const matchById = new Map(matches.map((m) => [m.id, m]));

  let searchedMessageCount = 0;
  let lockedSkippedCount = 0;
  const results: LocalSearchResult[] = [];

  if (!query) {
    return { scope: "downloaded_local_only", searchedMessageCount: 0, lockedSkippedCount: 0, results: [] };
  }

  // Search newest-first so most relevant recent messages appear at the top
  const sorted = [...messages]
    .filter((m) => (!matchIdFilter || m.match_id === matchIdFilter) && !m.deleted_at && m.kind === "text")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  for (const msg of sorted) {
    const match = matchById.get(msg.match_id);
    if (!match) continue;
    const plain = readMessageFn(msg, match.other_user);
    if (plain === null) {
      lockedSkippedCount++;
      continue;
    }
    searchedMessageCount++;
    if (plain.toLowerCase().includes(query)) {
      results.push({
        matchId: match.id,
        partnerName: match.other_user?.name || "Match",
        partnerAvatar: match.other_user?.photos?.[0],
        messageId: msg.id,
        senderId: msg.sender_id,
        createdAt: msg.created_at,
        snippet: buildSnippet(plain, query),
        decryptedText: plain,
      });
      if (results.length >= limit) break;
    }
  }

  return {
    scope: "downloaded_local_only",
    searchedMessageCount,
    lockedSkippedCount,
    results,
  };
}
