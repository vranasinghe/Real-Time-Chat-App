import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { API_BASE, BACKEND_URL } from "./config";
import { ALLOWED_IMAGE_TYPES } from "./imagePicker";
import { apiJson, authFetch } from "./api";
import { lockPhoto } from "./e2ee";
import { openPhoto, toBase64 } from "./e2ee/core";

export const MEDIA_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const isMediaActive = (item: { created_at: string; expires_at?: string | null }, now = Date.now()) =>
  now < (item.expires_at ? Date.parse(item.expires_at) : Date.parse(item.created_at) + MEDIA_LIFETIME_MS);

// Files that need the member's credentials: chat photos, statuses and private photo albums.
const isPrivatePath = (uri: string) => uri.startsWith("/api/media/") || uri.startsWith("/api/private-photos/");

export function privateMediaSource(uri: string, token: string | null) {
  const url = isPrivatePath(uri) ? `${Platform.OS === "web" ? API_BASE : BACKEND_URL}${uri}` : uri;
  // Only attach credentials to this app's private endpoints, never to external URLs.
  return { uri: url, ...(Platform.OS !== "web" && token && isPrivatePath(uri) ? { headers: { Authorization: `Bearer ${token}` } } : {}) };
}

// Web live-demo sessions carry a per-tab bearer token instead of the shared cookie, and an <img>/<video>
// element cannot send an Authorization header. So on web with a token, download the private file with the
// header and show it from a temporary blob URL. Everywhere else the normal source is used unchanged.
// Returns null while the file is loading, or if it could not be loaded (onFailed tells the two apart).
export function usePrivateMediaSource(uri: string, token: string | null, onFailed?: () => void) {
  const needsFetch = Platform.OS === "web" && !!token && isPrivatePath(uri);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const failed = useRef(onFailed);
  useEffect(() => { failed.current = onFailed; }, [onFailed]);
  useEffect(() => {
    setBlobUrl(null);
    if (!needsFetch) return;
    let alive = true;
    let created: string | null = null;
    authFetch(uri)
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.blob(); })
      .then(blob => { if (alive) { created = URL.createObjectURL(blob); setBlobUrl(created); } })
      .catch(() => { if (alive) failed.current?.(); });
    return () => { alive = false; if (created) URL.revokeObjectURL(created); };
  }, [uri, needsFetch]);
  if (needsFetch) return blobUrl ? { uri: blobUrl } : null;
  return privateMediaSource(uri, token);
}

/** Reads a picked file (file://, content://, data: or blob:) into memory, ready to upload. */
export async function readLocalFile(uri: string): Promise<ArrayBuffer> {
  if (Platform.OS !== "web" && /^(file|content):/.test(uri)) {
    const { File } = await import("expo-file-system");
    const bytes = await new File(uri).bytes();
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
  const response = await fetch(uri);
  if (!response.ok) throw new Error("Could not read the selected file.");
  return response.arrayBuffer();
}

/** What an encrypted photo message says: which upload it is, and how to open and show it. */
interface PhotoContent { id: string; key: string; type: string }

/** Locks a photo on this device and uploads it. `content` is the text of the message to send (see PhotoContent). */
export async function uploadChatPhoto(uri: string, type: string, matchId: string) {
  const photo = new Uint8Array(await readLocalFile(uri));
  if (!photo.length || photo.length > 5 * 1024 * 1024) throw new Error("Photos must be 5 MB or smaller.");
  const { key, sealed } = lockPhoto(photo);
  const media = await apiJson<{ id: string; expires_at: string }>(`/api/media?purpose=chat&encrypted=1&matchId=${encodeURIComponent(matchId)}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: sealed as BodyInit,
  });
  return { id: media.id, expiresAt: media.expires_at, content: JSON.stringify({ id: media.id, key, type } satisfies PhotoContent) };
}

/** Downloads and opens an encrypted chat photo. Returns null while loading or if it cannot be shown (`failed`). */
export function useChatPhoto(content: string | null) {
  const [state, setState] = useState<{ uri: string | null; failed: boolean }>({ uri: null, failed: false });
  useEffect(() => {
    setState({ uri: null, failed: content === null });
    if (content === null) return;
    let alive = true;
    let blobUrl: string | null = null;
    const load = async () => {
      const { id, key, type } = JSON.parse(content) as PhotoContent;
      // The server cannot check an encrypted file, so only plain picture types are ever shown.
      if (!/^[0-9a-f-]{36}$/i.test(id) || !ALLOWED_IMAGE_TYPES.includes(type)) throw new Error("Not a photo");
      const response = await authFetch(`/api/media/${id}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const photo = openPhoto(key, new Uint8Array(await response.arrayBuffer()));
      if (!alive) return;
      if (Platform.OS === "web") blobUrl = URL.createObjectURL(new Blob([photo as BlobPart], { type }));
      setState({ uri: blobUrl ?? `data:${type};base64,${toBase64(photo)}`, failed: false });
    };
    load().catch(() => { if (alive) setState({ uri: null, failed: true }); });
    return () => { alive = false; if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [content]);
  return state;
}

export async function uploadEphemeralMedia(uri: string, type: "image" | "video", purpose: "chat" | "story", matchId?: string) {
  const body = await readLocalFile(uri);
  const limit = (type === "video" ? 25 : 5) * 1024 * 1024;
  if (!body.byteLength || body.byteLength > limit) throw new Error(type === "video" ? "Videos must be 25 MB or smaller." : "Photos must be 5 MB or smaller.");
  const query = `purpose=${purpose}${matchId ? `&matchId=${encodeURIComponent(matchId)}` : ""}`;
  const response = await authFetch(`/api/media?${query}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" },
    body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not upload media.");
  return data as { id: string; url: string; expires_at: string; media_type: "image" | "video" };
}
