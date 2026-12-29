// Private photo album: the member's own photos, whole-album sharing, and per-photo
// view-once / expiring grants per match.
// Results stay in screen state on purpose: they are never written to the app's saved storage.

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiJson } from "./api";
import { readLocalFile } from "./media";
import { MAX_IMAGE_BYTES, type PickedImage } from "./imagePicker";
import { useAppStore } from "./store";

const BASE = "/api/private-photos";
const matchPath = (matchId: string) => `${BASE}/matches/${encodeURIComponent(matchId)}`;

export type ExpiryHours = null | 1 | 24 | 168;

export interface PrivatePhoto {
  id: string;
  url: string;
  created_at: string;
  grant_id?: string | null;
  view_once?: boolean;
  expires_at?: string | null;
}

export interface OwnedPhotoGrant {
  id: string;
  view_once: boolean;
  expires_at: string | null;
  viewed_at: string | null;
  expired: boolean;
  consumed: boolean;
  active: boolean;
}

export interface OwnedMatchPhoto {
  id: string;
  url: string;
  created_at: string;
  grant: OwnedPhotoGrant | null;
}

export interface PrivateAlbum { photos: PrivatePhoto[]; maximum: number; shared_with: number }

export interface MatchPhotos {
  /** I share my whole album with this match */
  sharing: boolean;
  my_count: number;
  partner_sharing: boolean;
  photos: PrivatePhoto[];
  my_photos?: OwnedMatchPhoto[];
}

export interface ConsumedPrivatePhoto {
  photo_id: string;
  content_type: string;
  data_base64: string;
  viewed_at: string;
  view_once: boolean;
}

export const getAlbum = () => apiJson<PrivateAlbum>(BASE);
export const removePrivatePhoto = (id: string) => apiJson(`${BASE}/${id}`, { method: "DELETE" });
export const getMatchPhotos = (matchId: string) => apiJson<MatchPhotos>(matchPath(matchId));
export const setSharing = (matchId: string, on: boolean) =>
  apiJson<{ sharing: boolean }>(`${matchPath(matchId)}/share`, { method: on ? "PUT" : "DELETE", retry: true });

export const shareSinglePhoto = (
  matchId: string,
  photoId: string,
  options: { viewOnce?: boolean; expiresInHours?: ExpiryHours } = {}
) =>
  apiJson<{ grant: OwnedPhotoGrant }>(`${matchPath(matchId)}/photos/${encodeURIComponent(photoId)}/share`, {
    method: "PUT",
    body: JSON.stringify({
      view_once: Boolean(options.viewOnce),
      expires_in_hours: options.expiresInHours ?? null,
    }),
    retry: true,
  });

export const revokeSinglePhoto = (matchId: string, photoId: string) =>
  apiJson<{ revoked: boolean }>(`${matchPath(matchId)}/photos/${encodeURIComponent(photoId)}/share`, {
    method: "DELETE",
    retry: true,
  });

export const consumeViewOncePhoto = (matchId: string, photoId: string) =>
  apiJson<ConsumedPrivatePhoto>(`${matchPath(matchId)}/photos/${encodeURIComponent(photoId)}/consume`, {
    method: "POST",
  });

export function formatExpiryRemaining(expiresAt: string | null | undefined, nowMs = Date.now()): string | null {
  if (!expiresAt) return null;
  const diffMs = new Date(expiresAt).getTime() - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "Expired";
  const mins = Math.ceil(diffMs / 60000);
  if (mins < 60) return `${mins}m left`;
  const hours = Math.ceil(mins / 60);
  if (hours < 24) return `${hours}h left`;
  const days = Math.ceil(hours / 24);
  return `${days}d left`;
}

export async function addPrivatePhoto(photo: PickedImage) {
  const body = await readLocalFile(photo.uri);
  if (!body.byteLength || body.byteLength > MAX_IMAGE_BYTES) throw new Error("Photos must be 5 MB or smaller.");
  return apiJson<PrivatePhoto>(BASE, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
}

/** Private photos need the backend, so the offline demo does not have them. */
export const usePrivatePhotosEnabled = () => useAppStore(s => s.session && !s.isDemo && !!s.user);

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
    const counter = latest;
    void reload();
    return () => { counter.current++; };
  }, [reload, revision]);

  // Never show one match's photos on another match's screen while the new ones load.
  return { data: loaded && loaded.matchId === matchId ? loaded.data : null, error, reload };
}
