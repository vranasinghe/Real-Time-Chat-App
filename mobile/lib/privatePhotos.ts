// Private photo album: the member's own photos, and what a match shares.
// Results stay in screen state on purpose: they are never written to the app's saved storage.

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiJson } from "./api";
import { readLocalFile } from "./media";
import { MAX_IMAGE_BYTES, type PickedImage } from "./imagePicker";
import { useAppStore } from "./store";

const BASE = "/api/private-photos";
const matchPath = (matchId: string) => `${BASE}/matches/${encodeURIComponent(matchId)}`;

export interface PrivatePhoto { id: string; url: string; created_at: string }
export interface PrivateAlbum { photos: PrivatePhoto[]; maximum: number; shared_with: number }
export interface MatchPhotos {
  /** I share my album with this match */
  sharing: boolean;
  my_count: number;
  partner_sharing: boolean;
  photos: PrivatePhoto[];
}

export const getAlbum = () => apiJson<PrivateAlbum>(BASE);
export const removePrivatePhoto = (id: string) => apiJson(`${BASE}/${id}`, { method: "DELETE" });
export const getMatchPhotos = (matchId: string) => apiJson<MatchPhotos>(matchPath(matchId));
export const setSharing = (matchId: string, on: boolean) =>
  apiJson<{ sharing: boolean }>(`${matchPath(matchId)}/share`, { method: on ? "PUT" : "DELETE", retry: true });

export async function addPrivatePhoto(photo: PickedImage) {
  const body = await readLocalFile(photo.uri);
  if (!body.byteLength || body.byteLength > MAX_IMAGE_BYTES) throw new Error("Photos must be 5 MB or smaller.");
  return apiJson<PrivatePhoto>(BASE, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
}

/** Private photos need a member account: the live demo and the offline demo do not have them. */
export const usePrivatePhotosEnabled = () => useAppStore(s => s.session && !s.isDemo && !!s.user && !s.user.is_demo);

/** What this match shares, refreshed whenever the server says something changed. Pass undefined to switch it off. */
export function useMatchPhotos(matchId: string | undefined) {
  const revision = useAppStore(s => s.privatePhotosRevision);
  const [loaded, setLoaded] = useState<{ matchId: string; data: MatchPhotos } | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    if (!matchId) return;
    try {
      const data = await getMatchPhotos(matchId);
      if (request !== latest.current) return;
      setLoaded({ matchId, data });
      setError("");
    } catch (err) {
      if (request !== latest.current) return;
      // Access is gone: drop the photos. A network problem keeps what is on screen.
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) setLoaded(null);
      setError(err instanceof Error ? err.message : "Could not load private photos.");
    }
  }, [matchId]);

  useEffect(() => {
    void reload();
    return () => { latest.current++; };
  }, [reload, revision]);

  // Never show one match's photos on another match's screen while the new ones load.
  return { data: loaded && loaded.matchId === matchId ? loaded.data : null, error, reload };
}
