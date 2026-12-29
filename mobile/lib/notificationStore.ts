import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { IS_WEB } from "./config";
import {
  accountStateOf,
  completeAccounts,
  DEFAULT_NOTIFICATION_PREFS,
  type AccountNotificationState,
  type ByAccount,
  type NotificationPrefs,
} from "./notificationState";
import type { Match, Message, Profile } from "./types";

export type { NotificationPrefs };

export type NotificationCategory = "match" | "message" | "like";

export interface LiveNotificationBanner {
  id: string;
  accountId: string; // Whose banner this is
  notificationId?: string;
  type: NotificationCategory;
  title: string;
  body: string;
  avatar?: string;
  matchId?: string;
  createdAt: number;
}

export interface DerivedNotification {
  id: string;
  type: NotificationCategory;
  title: string;
  body: string;
  time: string;
  rawTime: number;
  avatar?: string;
  matchId?: string;
  unread: boolean;
}

const MAX_TRACKED_IDS = 200;

const appendUniqueCapped = (list: string[], additions: string[]): string[] => {
  const seen = new Set(list);
  const next = [...list];
  for (const id of additions) {
    if (id && !seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  return next.length > MAX_TRACKED_IDS ? next.slice(next.length - MAX_TRACKED_IDS) : next;
};

export function getWebNotificationPermission(): "granted" | "denied" | "default" | "unsupported" {
  if (!IS_WEB || typeof window === "undefined" || typeof window.Notification === "undefined") {
    return "unsupported";
  }
  return window.Notification.permission;
}

export async function requestWebNotificationPermission(): Promise<"granted" | "denied" | "default" | "unsupported"> {
  if (!IS_WEB || typeof window === "undefined" || typeof window.Notification === "undefined") {
    return "unsupported";
  }
  if (window.Notification.permission === "granted") return "granted";
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

function maybeSendWebNotification(banner: LiveNotificationBanner) {
  if (!IS_WEB || typeof window === "undefined" || typeof window.Notification === "undefined") return;
  if (window.Notification.permission !== "granted") return;
  // Only pop OS/browser notification when tab is backgrounded or not focused
  if (typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus()) return;
  try {
    const n = new window.Notification(banner.title, {
      body: banner.body,
      icon: banner.avatar || undefined,
      tag: banner.notificationId || banner.id,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore browser notification errors in restricted contexts
  }
}

interface NotificationStore {
  byAccount: ByAccount;
  activeBanner: LiveNotificationBanner | null;

  getAccountState: (accountId: string | undefined) => AccountNotificationState;
  updatePrefs: (accountId: string | undefined, patch: Partial<NotificationPrefs>) => void;
  resetPrefs: (accountId: string | undefined) => void;
  markRead: (accountId: string | undefined, ids: string[]) => void;
  dismissNotification: (accountId: string | undefined, id: string) => void;
  clearDismissed: (accountId: string | undefined) => void;
  pushLiveNotification: (
    accountId: string | undefined,
    payload: Omit<LiveNotificationBanner, "id" | "accountId" | "createdAt">,
    options?: { force?: boolean }
  ) => void;
  dismissBanner: () => void;
}

export const useNotificationStore = create<NotificationStore>()(
  persist(
    (set, get) => ({
      byAccount: {},
      activeBanner: null,

      getAccountState: (accountId) => accountStateOf(get().byAccount, accountId),

      updatePrefs: (accountId, patch) => {
        if (!accountId) return;
        set((state) => {
          const current = accountStateOf(state.byAccount, accountId);
          return {
            byAccount: {
              ...state.byAccount,
              [accountId]: {
                ...current,
                prefs: { ...DEFAULT_NOTIFICATION_PREFS, ...current.prefs, ...patch },
              },
            },
          };
        });
      },

      resetPrefs: (accountId) => {
        if (!accountId) return;
        set((state) => {
          const current = accountStateOf(state.byAccount, accountId);
          return {
            byAccount: {
              ...state.byAccount,
              [accountId]: {
                ...current,
                prefs: { ...DEFAULT_NOTIFICATION_PREFS },
              },
            },
          };
        });
      },

      markRead: (accountId, ids) => {
        if (!accountId || ids.length === 0) return;
        set((state) => {
          const current = accountStateOf(state.byAccount, accountId);
          return {
            byAccount: {
              ...state.byAccount,
              [accountId]: {
                ...current,
                readIds: appendUniqueCapped(current.readIds ?? [], ids),
              },
            },
          };
        });
      },

      dismissNotification: (accountId, id) => {
        if (!accountId || !id) return;
        set((state) => {
          const current = accountStateOf(state.byAccount, accountId);
          return {
            byAccount: {
              ...state.byAccount,
              [accountId]: {
                ...current,
                readIds: appendUniqueCapped(current.readIds ?? [], [id]),
                dismissedIds: appendUniqueCapped(current.dismissedIds ?? [], [id]),
              },
            },
          };
        });
      },

      clearDismissed: (accountId) => {
        if (!accountId) return;
        set((state) => {
          const current = accountStateOf(state.byAccount, accountId);
          return {
            byAccount: {
              ...state.byAccount,
              [accountId]: {
                ...current,
                dismissedIds: [],
              },
            },
          };
        });
      },

      pushLiveNotification: (accountId, payload, options) => {
        if (!accountId) return;
        const account = get().getAccountState(accountId);
        const prefs = account.prefs;
        const force = options?.force === true;

        if (!force) {
          if (prefs.quietMode) return;
          if (payload.type === "match" && !prefs.matches) return;
          if (payload.type === "message" && !prefs.messages) return;
          if (payload.type === "like" && !prefs.likes) return;
        }

        const banner: LiveNotificationBanner = {
          ...payload,
          accountId,
          id: `banner-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          createdAt: Date.now(),
        };

        if (force || prefs.inAppBanners) {
          set({ activeBanner: banner });
        }
        if (prefs.browserNotifications) {
          maybeSendWebNotification(banner);
        }
      },

      dismissBanner: () => set({ activeBanner: null }),
    }),
    {
      name: "dateza-notifications-v1",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ byAccount: state.byAccount }),
      merge: (saved, current) => ({
        ...current,
        byAccount: completeAccounts((saved as Partial<NotificationStore> | undefined)?.byAccount),
      }),
    }
  )
);

function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(timestampMs).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function buildAccountNotifications(params: {
  user: Profile | null;
  matches: Match[];
  messages: Message[];
  likesYou: Profile[];
  readMessage: (message: Message, otherUser?: Profile) => string | null;
  accountState: AccountNotificationState;
}): DerivedNotification[] {
  const { user, matches, messages, likesYou, readMessage, accountState } = params;
  const { prefs, readIds, dismissedIds } = accountState;
  const readSet = new Set(readIds);
  const dismissedSet = new Set(dismissedIds);
  const items: DerivedNotification[] = [];

  if (prefs.matches) {
    for (const m of matches) {
      const id = `notif-match-${m.id}`;
      if (dismissedSet.has(id)) continue;
      const rawTime = Date.parse(m.created_at) || Date.now();
      items.push({
        id,
        type: "match",
        title: m.other_user?.name || "New Match",
        body: "Matched with you — say hello!",
        time: formatRelativeTime(rawTime),
        rawTime,
        avatar: m.other_user?.photos?.[0],
        matchId: m.id,
        unread: !readSet.has(id),
      });
    }
  }

  if (prefs.messages) {
    for (const m of matches) {
      // Combine in-memory messages with server-provided match.last_message
      const incoming = messages.filter((msg) => msg.match_id === m.id && msg.sender_id !== user?.id);
      let latest: Message | null = incoming.length > 0 ? incoming[incoming.length - 1] : null;
      if (m.last_message && m.last_message.sender_id !== user?.id) {
        if (!latest || Date.parse(m.last_message.created_at) >= Date.parse(latest.created_at)) {
          latest = m.last_message;
        }
      }
      if (!latest) continue;

      const id = `notif-msg-${latest.id}`;
      if (dismissedSet.has(id)) continue;

      const rawTime = Date.parse(latest.created_at) || Date.now();
      let body: string;
      if (!prefs.showMessagePreview) {
        body = latest.kind === "image" ? "Sent you a photo" : "Sent you a new message";
      } else if (latest.kind === "image") {
        body = "Sent you a photo";
      } else {
        const plain = readMessage(latest, m.other_user);
        body = plain ? `"${plain}"` : "Sent you an encrypted message";
      }

      const unread = (m.unread_count ?? 0) > 0 && !readSet.has(id);
      items.push({
        id,
        type: "message",
        title: m.other_user?.name || "New Message",
        body,
        time: formatRelativeTime(rawTime),
        rawTime,
        avatar: m.other_user?.photos?.[0],
        matchId: m.id,
        unread,
      });
    }
  }

  if (prefs.likes) {
    const matchedUserIds = new Set(matches.map((m) => m.other_user?.id).filter(Boolean));
    for (const profile of likesYou) {
      if (matchedUserIds.has(profile.id)) continue;
      const id = `notif-like-${profile.id}`;
      if (dismissedSet.has(id)) continue;
      const rawTime = Date.now() - 60_000; // Recent activity
      items.push({
        id,
        type: "like",
        title: profile.name,
        body: "Liked your profile",
        time: "Recent",
        rawTime,
        avatar: profile.photos?.[0],
        unread: !readSet.has(id),
      });
    }
  }

  return items.sort((a, b) => b.rawTime - a.rawTime);
}
