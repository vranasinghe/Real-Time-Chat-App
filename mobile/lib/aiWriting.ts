// AI writing help. The member always edits, saves or sends the text; nothing here does it for them.
// Chat messages are never passed to these calls.

import { useEffect, useState } from "react";
import { apiJson } from "./api";
import { useAppStore } from "./store";

export interface BioSuggestion { style: "funny" | "sincere" | "short"; text: string }

const ask = async <T>(path: string, body: object) =>
  (await apiJson<{ suggestions: T[] }>(`/api/ai/${path}`, { method: "POST", body: JSON.stringify(body) })).suggestions;

export const suggestBios = (answers: string[], bio: string) => ask<BioSuggestion>("bio", { answers, bio });
export const suggestOpeners = (matchId: string) => ask<string>("icebreakers", { match_id: matchId });

let known: boolean | undefined; // the server's answer, asked once each time the app runs

/** Whether the server offers AI help. False until it says so, and always in the offline demo. */
export function useAiEnabled() {
  const online = useAppStore(s => s.session && !s.isDemo && !!s.user);
  const [enabled, setEnabled] = useState(known ?? false);
  useEffect(() => {
    if (!online || known !== undefined) return;
    let active = true;
    apiJson<{ enabled: boolean }>("/api/ai/status").then(status => {
      known = status.enabled;
      if (active) setEnabled(known);
    }).catch(() => {}); // no buttons for now; asked again on the next screen
    return () => { active = false; };
  }, [online]);
  return online && enabled;
}
