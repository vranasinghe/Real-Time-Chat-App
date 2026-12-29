// Pure, Node-testable deep-link resolver for UPG-08 server-backed notifications.
// Ensures only authorized internal Dateza routes are ever navigated to from notifications or push payloads.

export type ServerNotificationType =
  | "new_message"
  | "new_match"
  | "new_like"
  | "incoming_call"
  | "missed_call"
  | "private_photo_share"
  | "security_alert"
  | "moderation_update";

export interface ResolvedRoute {
  pathname:
    | "/chat-thread"
    | "/(tabs)/likes"
    | "/(tabs)/chat"
    | "/profile/privacy-account"
    | "/profile/notifications"
    | "/profile/message-security"
    | "/notifications";
  params?: Record<string, string>;
}

const SAFE_MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function parseNotificationDeepLink(
  deepLink: string | null | undefined,
  fallbackType?: ServerNotificationType,
  metadata?: { match_id?: string } | null
): ResolvedRoute {
  const raw = typeof deepLink === "string" ? deepLink.trim() : "";

  if (raw.startsWith("/chat-thread")) {
    const qIndex = raw.indexOf("?");
    if (qIndex !== -1) {
      const sp = new URLSearchParams(raw.slice(qIndex + 1));
      const matchId = sp.get("matchId") || metadata?.match_id || "";
      if (SAFE_MATCH_ID_RE.test(matchId)) {
        return { pathname: "/chat-thread", params: { matchId } };
      }
    } else if (metadata?.match_id && SAFE_MATCH_ID_RE.test(metadata.match_id)) {
      return { pathname: "/chat-thread", params: { matchId: metadata.match_id } };
    }
    return { pathname: "/(tabs)/chat" };
  }

  if (raw === "/(tabs)/likes") return { pathname: "/(tabs)/likes" };
  if (raw === "/(tabs)/chat") return { pathname: "/(tabs)/chat" };
  if (raw === "/profile/privacy-account") return { pathname: "/profile/privacy-account" };
  if (raw === "/profile/notifications") return { pathname: "/profile/notifications" };
  if (raw === "/profile/message-security") return { pathname: "/profile/message-security" };

  if (fallbackType === "new_like") return { pathname: "/(tabs)/likes" };
  if (fallbackType === "security_alert" || fallbackType === "moderation_update") {
    return { pathname: "/profile/privacy-account" };
  }
  if (
    (fallbackType === "new_message" ||
      fallbackType === "new_match" ||
      fallbackType === "private_photo_share") &&
    metadata?.match_id &&
    SAFE_MATCH_ID_RE.test(metadata.match_id)
  ) {
    return { pathname: "/chat-thread", params: { matchId: metadata.match_id } };
  }

  return { pathname: "/notifications" };
}
