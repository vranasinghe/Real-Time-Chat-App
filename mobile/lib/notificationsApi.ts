// Typed client for UPG-08 server-backed Notification Center, preferences, and push devices.

import { apiJson } from "./api";
import type { ServerNotificationType } from "./notificationLinks";

export interface ServerNotification {
  id: string;
  type: ServerNotificationType;
  title: string;
  body: string;
  deep_link: string;
  actor_id: string | null;
  entity_id: string | null;
  metadata: { match_id?: string; message_id?: number; appeal_id?: string };
  read_at: string | null;
  created_at: string;
}

export interface NotificationsPage {
  notifications: ServerNotification[];
  unread_count: number;
  has_more: boolean;
  next_cursor: string | null;
}

export interface ServerNotificationPrefs {
  new_message: boolean;
  new_match: boolean;
  new_like: boolean;
  calls: boolean;
  private_photo_share: boolean;
  security_alert: boolean;
  moderation_update: boolean;
  push_enabled: boolean;
  web_push_enabled: boolean;
  quiet_mode: boolean;
  show_previews: boolean;
}

export interface PushDeviceRecord {
  id: string;
  platform: "ios" | "android" | "web";
  provider: "expo" | "web_push";
  device_label: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface PushConfigResponse {
  expo_push_enabled: boolean;
  web_push_supported: boolean;
  vapid_public_key: string | null;
}

export function fetchNotificationsPage(params: {
  limit?: number;
  before?: string | null;
  unreadOnly?: boolean;
  type?: ServerNotificationType | null;
} = {}): Promise<NotificationsPage> {
  const sp = new URLSearchParams();
  if (params.limit) sp.set("limit", String(params.limit));
  if (params.before) sp.set("before", params.before);
  if (params.unreadOnly) sp.set("unreadOnly", "true");
  if (params.type) sp.set("type", params.type);
  const qs = sp.toString();
  return apiJson<NotificationsPage>(`/api/notifications${qs ? `?${qs}` : ""}`, {
    method: "GET",
    retry: true,
  });
}

export function markServerNotificationRead(id: string): Promise<{ id: string; read_at: string }> {
  return apiJson<{ id: string; read_at: string }>(`/api/notifications/${encodeURIComponent(id)}/read`, {
    method: "POST",
  });
}

export function markAllServerNotificationsRead(): Promise<{ marked_read: number }> {
  return apiJson<{ marked_read: number }>("/api/notifications/read-all", { method: "POST" });
}

export function fetchServerNotificationPrefs(): Promise<{ preferences: ServerNotificationPrefs }> {
  return apiJson<{ preferences: ServerNotificationPrefs }>("/api/notifications/preferences", {
    method: "GET",
    retry: true,
  });
}

export function updateServerNotificationPrefs(
  patch: Partial<ServerNotificationPrefs>
): Promise<{ preferences: ServerNotificationPrefs }> {
  return apiJson<{ preferences: ServerNotificationPrefs }>("/api/notifications/preferences", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function listPushDevices(): Promise<{ devices: PushDeviceRecord[] }> {
  return apiJson<{ devices: PushDeviceRecord[] }>("/api/notifications/devices", {
    method: "GET",
    retry: true,
  });
}

export function registerPushDevice(payload: {
  platform: "ios" | "android" | "web";
  provider: "expo" | "web_push";
  push_token: string;
  subscription?: Record<string, unknown> | null;
  device_label?: string | null;
}): Promise<{ device: PushDeviceRecord }> {
  return apiJson<{ device: PushDeviceRecord }>("/api/notifications/devices", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function unregisterPushDeviceByToken(pushToken: string): Promise<{ unregistered: boolean }> {
  return apiJson<{ unregistered: boolean }>("/api/notifications/devices/unregister", {
    method: "POST",
    body: JSON.stringify({ push_token: pushToken }),
  });
}

export function removePushDevice(id: string): Promise<{ removed: true; id: string }> {
  return apiJson<{ removed: true; id: string }>(`/api/notifications/devices/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchPushConfig(): Promise<PushConfigResponse> {
  return apiJson<PushConfigResponse>("/api/notifications/push-config", {
    method: "GET",
    retry: true,
  });
}
