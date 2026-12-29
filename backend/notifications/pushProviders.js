// UPG-08: Swappable Push Notification Provider adapters (Expo Push + Web Push).
// External push APIs remain DISABLED by default unless explicitly configured via env vars so
// local/test environments never make surprise external network calls or fake delivery success.

const DEFAULT_TIMEOUT_MS = 10000;

class ExpoPushProvider {
  constructor({ enabled = process.env.EXPO_PUSH_ENABLED === "true", endpoint = "https://exp.host/--/api/v2/push/send", accessToken = process.env.EXPO_ACCESS_TOKEN || "" } = {}) {
    this.name = "expo";
    this.enabled = Boolean(enabled);
    this.endpoint = endpoint;
    this.accessToken = accessToken;
  }

  async send({ device, payload }) {
    if (!this.enabled) {
      return {
        status: "skipped",
        errorCode: "expo_push_not_configured",
        errorMessage: "Expo push delivery is disabled (set EXPO_PUSH_ENABLED=true with EAS credentials).",
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    timer.unref?.();
    try {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
      };
      if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;

      const res = await fetch(this.endpoint, {
        method: "POST",
        signal: controller.signal,
        headers,
        body: JSON.stringify({
          to: device.push_token,
          title: payload.title,
          body: payload.body,
          data: {
            notification_id: payload.notification_id,
            type: payload.type,
            deep_link: payload.deep_link,
          },
          sound: "default",
        }),
      });

      if (res.status >= 500 || res.status === 429) {
        return { status: "retryable_error", errorCode: `http_${res.status}`, errorMessage: "Expo push service temporarily unavailable." };
      }
      const json = await res.json().catch(() => null);
      const ticket = Array.isArray(json?.data) ? json.data[0] : json?.data;

      if (ticket?.status === "ok") {
        return { status: "sent", receiptId: ticket.id || null };
      }
      const detailErr = ticket?.details?.error || "";
      if (detailErr === "DeviceNotRegistered") {
        return { status: "invalid_token", errorCode: "DeviceNotRegistered", errorMessage: ticket?.message || "Device token is no longer registered." };
      }
      if (!res.ok || ticket?.status === "error") {
        return { status: "permanent_error", errorCode: detailErr || `http_${res.status}`, errorMessage: ticket?.message || "Expo push rejected request." };
      }
      return { status: "permanent_error", errorCode: "unexpected_response", errorMessage: "Malformed Expo push response." };
    } catch (err) {
      return {
        status: "retryable_error",
        errorCode: err?.name === "AbortError" ? "timeout" : "network_error",
        errorMessage: err?.message || "Expo push network error",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

class WebPushProvider {
  constructor({ vapidPublicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY || "", vapidPrivateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY || "" } = {}) {
    this.name = "web_push";
    this.vapidPublicKey = vapidPublicKey.trim();
    this.vapidPrivateKey = vapidPrivateKey.trim();
    this.enabled = Boolean(this.vapidPublicKey && this.vapidPrivateKey);
  }

  async send({ device }) {
    if (!this.enabled) {
      return {
        status: "skipped",
        errorCode: "web_push_not_configured",
        errorMessage: "Web Push VAPID keys are not configured.",
      };
    }
    const endpoint = device.subscription?.endpoint || device.push_token;
    if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
      return { status: "invalid_token", errorCode: "invalid_endpoint", errorMessage: "Invalid Web Push subscription endpoint." };
    }
    // Full RFC 8291 encrypted Web Push payload signing requires the `web-push` package + VAPID keys;
    // fail honestly rather than sending unencrypted push payloads.
    return {
      status: "skipped",
      errorCode: "web_push_sender_not_installed",
      errorMessage: "Install and enable the RFC 8291 web-push sender adapter with approved VAPID keys to dispatch live browser pushes.",
    };
  }
}

let providers = {
  expo: new ExpoPushProvider(),
  web_push: new WebPushProvider(),
};

function getPushProvider(name) {
  return providers[name] || null;
}

function setPushProviders(next) {
  providers = { ...providers, ...(next || {}) };
}

function resetPushProviders() {
  providers = {
    expo: new ExpoPushProvider(),
    web_push: new WebPushProvider(),
  };
}

function getPushConfigPublic() {
  return {
    expo_push_enabled: Boolean(providers.expo?.enabled),
    web_push_supported: Boolean(providers.web_push?.vapidPublicKey),
    vapid_public_key: providers.web_push?.vapidPublicKey || null,
  };
}

module.exports = {
  ExpoPushProvider,
  WebPushProvider,
  getPushProvider,
  setPushProviders,
  resetPushProviders,
  getPushConfigPublic,
};
