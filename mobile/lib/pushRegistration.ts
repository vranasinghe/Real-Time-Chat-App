// UPG-08: Platform-aware push registration (Web Push API on web; Expo SDK 54 native guard on iOS/Android).
// Never assumes native Expo push works on web; handles unsupported browsers, denied permissions,
// and unconfigured native credentials honestly.

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  fetchPushConfig,
  registerPushDevice,
  unregisterPushDeviceByToken,
} from "./notificationsApi";

const STORED_TOKEN_KEY = "dateza_registered_push_token_v1";

export type PushRegistrationOutcome =
  | { status: "registered"; provider: "web_push" | "expo"; token: string }
  | { status: "unsupported"; reason: string }
  | { status: "denied"; reason: string }
  | { status: "not_configured"; reason: string };

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = typeof atob === "function" ? atob(base64) : "";
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

export function isWebPushCapable(): boolean {
  return (
    Platform.OS === "web" &&
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

/**
 * Registers the current browser for Web Push when supported and server VAPID public key is configured.
 */
export async function registerWebPushDevice(): Promise<PushRegistrationOutcome> {
  if (!isWebPushCapable()) {
    return { status: "unsupported", reason: "This browser does not support Web Push notifications." };
  }

  const perm =
    window.Notification.permission === "granted"
      ? "granted"
      : await window.Notification.requestPermission().catch(() => window.Notification.permission);
  if (perm !== "granted") {
    return { status: "denied", reason: "Browser notification permission was not granted." };
  }

  const cfg = await fetchPushConfig();
  if (!cfg.web_push_supported || !cfg.vapid_public_key) {
    return {
      status: "not_configured",
      reason: "Server Web Push VAPID keys are not configured yet; browser foreground/tab alerts still work when permitted.",
    };
  }

  const reg = await navigator.serviceWorker.register("/sw-push.js");
  const existing = await reg.pushManager.getSubscription();
  const sub =
    existing ||
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.vapid_public_key) as unknown as BufferSource,
    }));

  const subJson = sub.toJSON();
  const endpoint = sub.endpoint;
  await registerPushDevice({
    platform: "web",
    provider: "web_push",
    push_token: endpoint,
    subscription: subJson as Record<string, unknown>,
    device_label: "Web Browser",
  });
  await AsyncStorage.setItem(STORED_TOKEN_KEY, endpoint).catch(() => {});
  return { status: "registered", provider: "web_push", token: endpoint };
}

/**
 * Native Expo push registration (strictly guarded to Platform.OS !== "web" per Expo SDK 54 docs).
 * Requires `expo-notifications` native module + EAS project credentials on a physical iOS/Android device.
 */
export async function registerNativePushDevice(): Promise<PushRegistrationOutcome> {
  if (Platform.OS === "web") {
    return { status: "unsupported", reason: "Expo native push is not supported on web. Use Web Push instead." };
  }
  return {
    status: "not_configured",
    reason: "Native Expo push requires an EAS development/production build with expo-notifications and APNs/FCM credentials on a physical device.",
  };
}

/**
 * Cleanly unregisters the current device's push token on logout.
 */
export async function unregisterCurrentPushDevice(): Promise<void> {
  try {
    const token = await AsyncStorage.getItem(STORED_TOKEN_KEY);
    if (token) {
      await unregisterPushDeviceByToken(token).catch(() => {});
      await AsyncStorage.removeItem(STORED_TOKEN_KEY).catch(() => {});
    }
  } catch {
    // Non-blocking on logout
  }
}
