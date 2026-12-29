import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import * as Crypto from "expo-crypto";

import { DEMO_USER, DEMO_PROFILES, DEMO_LIKES_YOU } from "./demoData";
import { BACKEND_URL, CONFIG_ERROR, IS_WEB, resolveMediaUrl } from "./config";
import { ApiError, apiJson, authFetch, configureApi, fetchSocketTicket } from "./api";
import { clearToken, loadToken, peekTabToken, saveToken } from "./tokenStore";
import { filterQuery, type DiscoveryFilters } from "./discovery";
import { isMediaActive, MEDIA_LIFETIME_MS, uploadEphemeralMedia } from "./media";
import { forgetKeys, readMessage, sealMessage, sealMessageEdit, sealNote, useEncryption, usesCurrentKeys } from "./e2ee";
import {
  enqueueEncryptedOutbox,
  markOutboxDelivered,
  mergeMessageSafely,
  selectNextDeliverable,
  updateOutboxStatus,
  type OutboxEntry,
} from "./outbox";
import { useNotificationStore } from "./notificationStore";
import { unregisterCurrentPushDevice } from "./pushRegistration";
import { bindCallSocket, useCallStore } from "./callStore";
import type {
  Profile, Swipe, Match, Message, MessageReaction, MessageStatus, LiveDemoPersona, LiveDemoStatus, LiveDemoRoom, ThreadState, Story,
} from "./types";

export { resolveMediaUrl };
export type {
  Profile, Swipe, Match, Message, MessageReaction, MessageStatus, LiveDemoPersona, LiveDemoStatus, LiveDemoRoom, ThreadState, Story, OutboxEntry,
};

// Applies resolveMediaUrl to a profile's photos (null/undefined pass through)
// The API can send photos/interests as null (e.g. profiles that never finished setup).
// Normalize to arrays so screens can safely read photos[0] / interests.map.
function withMedia<T extends { photos?: string[] | null; interests?: string[] | null } | null | undefined>(profile: T): T {
  if (!profile) return profile;
  return {
    ...profile,
    photos: Array.isArray(profile.photos) ? profile.photos.filter(Boolean).map(resolveMediaUrl) : [],
    interests: Array.isArray(profile.interests) ? profile.interests : [],
  };
}

// Global WebSocket reference
let socketConnection: Socket | null = null;









const THREAD_PAGE_SIZE = 30;

// RFC 4122 v4 id used to make sends idempotent
const generateClientId = (): string => {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
};

const sameMessage = (a: Message, b: Message) =>
  String(a.id) === String(b.id) || (!!a.client_id && a.client_id === b.client_id);

const isServerId = (id: Message["id"]) => typeof id === "number";

const newerOf = (a: Message | null | undefined, b: Message | null | undefined) => {
  if (!a) return b ?? null;
  if (!b) return a;
  if (isServerId(a.id) && isServerId(b.id)) return (b.id as number) > (a.id as number) ? b : a;
  return new Date(b.created_at).getTime() >= new Date(a.created_at).getTime() ? b : a;
};

// Highest read pointer we've already sent per match, so we don't spam the server
let connectionRevision = 0;
let discoveryRequest = 0;
const lastReadSent: Record<string, number> = {};


interface AppState {
  // Auth & Session
  user: Profile | null;
  session: boolean;
  token: string | null; // Native: persisted in secure storage. Web: null, except a per-tab live demo session (sessionStorage).
  profileSetupComplete: boolean;
  isDemo: boolean; // Offline demo session: no backend, no sign-in, nothing leaves the device (explicitly chosen)
  isInitialized: boolean; // Persisted state loaded and the stored session located (not persisted)
  socketConnected: boolean; // Live socket status (not persisted)

  // App Data
  profiles: Profile[];
  discoveryLoading: boolean;
  discoveryError: string | null;
  discoveryNextCursor: string | null;
  discoveryHasMore: boolean;
  likesYou: Profile[];
  swipes: Swipe[];
  matches: Match[];
  messages: Message[];
  stories: Story[];

  // Interactive Flow States
  activeMatch: { match: Match; profile: Profile } | null;

  // Chat
  outbox: OutboxEntry[]; // Durable encrypted-only offline outbox
  typingByMatch: Record<string, boolean>; // Ephemeral typing indicator state (not persisted)
  threads: Record<string, ThreadState>; // Paging state per match (not persisted)
  privatePhotosRevision: number; // Goes up when shared private photos may have changed (not persisted)
  activeThreadId: string | null; // Thread currently on screen: its messages don't count as unread

  // Actions
  initializeStore: () => Promise<void>;
  fetchDiscoveryProfiles: (throwOnError?: boolean) => Promise<void>;
  loadMoreDiscoveryProfiles: () => Promise<void>;
  recordRecommendationImpression: (profile: Profile, rankPosition: number) => void;
  demoDiscoveryFilters: DiscoveryFilters | null;
  fetchMatches: () => Promise<void>;
  fetchLikesYou: () => Promise<void>;
  signIn: (email: string, pass: string) => Promise<boolean>;
  signUp: (email: string, pass: string, name: string, birthdate: string, policies: { terms: string; privacy: string }) => Promise<boolean>;
  /** Re-reads the member from the server (verification status, eligibility) and opens real-time if now eligible. */
  refreshProfile: () => Promise<void>;
  signInWithGoogle: () => Promise<boolean>;
  enterDemoMode: () => Promise<void>;
  getLiveDemoStatus: () => Promise<LiveDemoStatus>;
  signInLiveDemo: (persona: string) => Promise<LiveDemoRoom>;
  joinLiveDemo: (invite: string) => Promise<LiveDemoRoom>;
  resetLiveDemo: () => Promise<LiveDemoRoom>;
  expireLiveDemo: () => Promise<void>;
  demoEnded: boolean;
  uploadPhoto: (asset: { uri: string; base64?: string | null }) => Promise<string>;
  completeSetup: (profileData: Partial<Profile>) => Promise<void>;
  signOut: () => Promise<void>;
  changePassword: (current: string, next: string) => Promise<void>;
  createQuickMatch: (profile: Profile) => Promise<{ success: boolean; error?: string }>;

  // Swipe Actions
  /** Throws only when a `message` could not be sent; the like is not recorded either. */
  recordSwipe: (swipeeId: string, direction: "like" | "pass" | "super", message?: string) => Promise<void>;
  clearActiveMatch: () => void;
  resetSwipes: () => void;

  // Chat Actions
  closedMatches: string[];
  removeConnection: (matchId?: string, userId?: string) => void;
  /** Throws, sending nothing, if the message cannot be encrypted. */
  sendMessage: (matchId: string, body: string, kind?: "text" | "image" | "voice" | "location", media?: { id?: string; expiresAt: string; durationMs?: number }, replyToMessageId?: number | null) => Promise<void>;
  retryMessage: (clientId: string) => Promise<void>;
  flushOutbox: (includeFailed?: boolean) => Promise<void>;
  editMessage: (matchId: string, messageId: number, newText: string) => Promise<void>;
  deleteMessage: (matchId: string, messageId: number) => Promise<void>;
  setMessageReaction: (matchId: string, messageId: number, emoji: string) => Promise<void>;
  removeMessageReaction: (matchId: string, messageId: number) => Promise<void>;
  pinMessage: (matchId: string, messageId: number) => Promise<void>;
  unpinMessage: (matchId: string, messageId: number) => Promise<void>;
  emitTypingStart: (matchId: string) => void;
  emitTypingStop: (matchId: string) => void;
  receiveMessage: (message: Message) => void;
  loadMessagesForMatch: (matchId: string) => Message[];
  loadThread: (matchId: string) => Promise<void>;
  loadOlderMessages: (matchId: string) => Promise<void>;
  markThreadRead: (matchId: string) => Promise<void>;
  setActiveThread: (matchId: string | null) => void;
  getSocketConnection: () => Socket | null;
  resumeConnection: () => Promise<void>;

  // Story Actions
  addStory: (mediaUrl: string, mediaType: "image" | "video") => Promise<void>;
  deleteStory: (storyId: string) => Promise<void>;
  fetchStories: () => Promise<void>;
  expireMedia: () => void;
}



// Dating features are open only when the SERVER says so (eligibility from /api/auth/me, login, ...).
const isEligible = (u?: Profile | null) => !!u?.eligibility?.eligible;

// PKCE helpers for the Google sign-in (the verifier never leaves the device except in the final exchange).
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
async function makePkce() {
  const verifier = toHex(await Crypto.getRandomBytesAsync(48)); // 96 characters, all unreserved
  const base64 = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 });
  const challenge = base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

const GOOGLE_ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  account_suspended: "This account is suspended.",
  account_banned: "This account has been closed for breaking the community rules.",
  account_closed: "This account is closed.",
  sign_in_failed: "Google sign-in failed. Make sure your Google address is verified and try again.",
};

// A real (backend-backed) session: signed in and not the offline demo
const isLiveSession = (s: { session: boolean; isDemo: boolean }) => s.session && !s.isDemo;

const waitForHydration = () =>
  new Promise<void>((resolve) => {
    if (useAppStore.persist.hasHydrated()) return resolve();
    const unsub = useAppStore.persist.onFinishHydration(() => {
      unsub();
      resolve();
    });
  });

function disconnectSocket() {
  if (socketConnection) {
    socketConnection.removeAllListeners();
    socketConnection.disconnect();
    socketConnection = null;
  }
  bindCallSocket(null);
}

const sentImpressionKeys = new Set<string>();
const typingExpireTimers: Record<string, ReturnType<typeof setTimeout>> = {};
const lastTypingSentAt: Record<string, number> = {};

function clearPartnerTyping(matchId: string) {
  if (typingExpireTimers[matchId]) {
    clearTimeout(typingExpireTimers[matchId]);
    delete typingExpireTimers[matchId];
  }
  useAppStore.setState((s) => {
    if (!s.typingByMatch[matchId]) return {};
    const next = { ...s.typingByMatch };
    delete next[matchId];
    return { typingByMatch: next };
  });
}

function resetRealtime() {
  disconnectSocket();
  useCallStore.getState().teardown("session_reset", null);
  connectionRevision++;
  Object.keys(lastReadSent).forEach((k) => delete lastReadSent[k]);
  Object.keys(typingExpireTimers).forEach((k) => {
    clearTimeout(typingExpireTimers[k]);
    delete typingExpireTimers[k];
  });
  Object.keys(lastTypingSentAt).forEach((k) => delete lastTypingSentAt[k]);
  sentImpressionKeys.clear();
}

// Wipes everything tied to the signed-in user, in memory and on disk. Used for logout,
// expired sessions and switching accounts. Never touches the network.
async function clearSessionLocal(demoEnded = false) {
  resetRealtime();
  const { codeSaved } = useEncryption.getState();
  useEncryption.getState().stop();
  const previous = useAppStore.getState().user;
  // Demo keys end with the session. On web, also remove localStorage keys once the recovery code is saved
  // so an expired session does not leave private keys behind on a shared browser.
  if (previous?.is_demo) await forgetKeys(previous.id, true).catch(() => {});
  else if (IS_WEB && previous?.id && codeSaved) await forgetKeys(previous.id, false).catch(() => {});
  await clearToken();
  useAppStore.setState({
    user: null,
    session: false,
    demoEnded,
    token: null,
    isDemo: false,
    socketConnected: false,
    profileSetupComplete: false,
    activeMatch: null,
    threads: {},
    closedMatches: [],
    activeThreadId: null,
    messages: [],
    matches: [],
    swipes: [],
    profiles: [],
    demoDiscoveryFilters: null,
    likesYou: [],
    stories: [],
  });
}

// Starts a fresh session from a login / sign-up response, discarding any previous
// account or offline-demo state first.
async function establishSession(data: { token?: string; user: Profile }, profileSetupComplete: boolean) {
  let token: string | null = null;
  if (!IS_WEB) {
    if (!data.token) throw new ApiError("The server did not return a session. Please try again.", "parse");
    token = data.token;
    await saveToken(token);
  } else if (data.token) {
    // Web live demo: a per-tab session (see tokenStore.ts)
    token = data.token;
    await saveToken(token);
  } else {
    // Web cookie session: drop any demo token this tab had, or it would win over the cookie
    await clearToken();
  }
  resetRealtime();
  useEncryption.getState().stop();
  useAppStore.setState({
    isDemo: false,
    token,
    user: withMedia(data.user),
    demoEnded: false,
    session: true,
    profileSetupComplete,
    activeMatch: null,
    threads: {},
    closedMatches: [],
    activeThreadId: null,
    swipes: [],
    matches: [],
    messages: [],
    profiles: [],
    demoDiscoveryFilters: null,
    likesYou: [],
    stories: [],
  });
  useAppStore.getState().getSocketConnection();
}

// Only one sign-in / sign-up at a time: a double tap gets the first request's result.
let authInFlight: Promise<any> | null = null;
function runExclusiveAuth<T>(task: () => Promise<T>): Promise<T> {
  if (authInFlight) return authInFlight;
  const run = task().finally(() => {
    authInFlight = null;
  });
  authInFlight = run;
  return run;
}

function establishLiveDemo(path: string, payload?: Record<string, string>) {
  if (authInFlight) return Promise.reject(new Error("Another sign-in is already in progress."));
  return runExclusiveAuth(async () => {
    const data = await apiJson<{ token: string; user: Profile; room: LiveDemoRoom }>(path, {
      method: "POST",
      body: payload ? JSON.stringify(payload) : undefined,
    });
    await establishSession(data, isEligible(data.user));
    const store = useAppStore.getState();
    await store.fetchMatches();
    void store.fetchDiscoveryProfiles();
    void store.fetchLikesYou();
    return data.room;
  });
}

// Confirms the stored session with the backend. A rejected session is cleared; a
// server that is unreachable keeps the saved session so the app still opens offline.
async function verifySession() {
  const revision = connectionRevision;
  try {
    const profile = await apiJson<Profile>("/api/auth/me", { retry: true });
    if (revision !== connectionRevision) return;
    useAppStore.setState({
      user: withMedia(profile),
      profileSetupComplete: isEligible(profile),
    });
    const store = useAppStore.getState();
    store.getSocketConnection();
    if (isEligible(profile)) {
      await Promise.all([store.fetchMatches(), store.fetchDiscoveryProfiles(), store.fetchLikesYou(), store.fetchStories()]);
    }
  } catch (e) {
    if (revision !== connectionRevision) return;
    if (e instanceof ApiError && e.kind === "http" && (e.status === 401 || e.status === 404)) {
      await clearSessionLocal();
    } else {
      console.warn("Could not verify the saved session; continuing with saved data", e);
      useAppStore.getState().getSocketConnection();
    }
  }
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      user: null,
      session: false,
      token: null,
      profileSetupComplete: false,
      isDemo: false,
      isInitialized: false,
      demoEnded: false,
      socketConnected: false,
      profiles: [],
      discoveryLoading: false,
      discoveryError: null,
      discoveryNextCursor: null,
      discoveryHasMore: false,
      demoDiscoveryFilters: null,
      likesYou: [],
      swipes: [],
      matches: [],
      messages: [],
      outbox: [],
      typingByMatch: {},
      stories: [],
      activeMatch: null,
      threads: {},
      closedMatches: [],
      activeThreadId: null,
      privatePhotosRevision: 0,

      initializeStore: async () => {
        WebBrowser.maybeCompleteAuthSession();
        await waitForHydration();
        get().expireMedia();

        // Any outbox item that was in flight when the app closed returns to "pending" so reconnect flushes it cleanly
        set((state) => ({
          outbox: (state.outbox ?? []).map((item) =>
            item.status === "sending" ? { ...item, status: "pending" as const } : item
          ),
          messages: state.messages.map((m) =>
            m.status === "sending" ? { ...m, status: "pending" as MessageStatus } : m
          ),
        }));

        // The offline demo was explicitly chosen and never talks to the backend.
        if (get().isDemo && !peekTabToken()) {
          set({ profiles: DEMO_PROFILES, likesYou: DEMO_LIKES_YOU, isInitialized: true });
          return;
        }

        // Native: the session token lives in secure storage. Older builds kept it in
        // AsyncStorage; move it over once.
        if (!IS_WEB) {
          let token = await loadToken();
          const legacy = get().token;
          if (!token && legacy) {
            token = legacy;
            await saveToken(legacy).catch(() => {});
          }
          set({ token });
        } else {
          // Web: a live demo session belongs to this tab only (null for cookie sessions)
          set({ token: await loadToken() });
        }

        const cachedDemo = get().user?.is_demo || get().user?.id.startsWith("demo-");
        if (cachedDemo || (IS_WEB && get().token)) {
          // Migrate away from the old shared cache. A private demo is always
          // loaded from its credential, never from another tab's persistence.
          set({ user: null, session: false, profileSetupComplete: false, matches: [], messages: [],
            swipes: [], stories: [], likesYou: [], profiles: [] });
        }
        const { session, token } = get();
        if (!session && token) {
          set({ session: true, isDemo: false });
          await verifySession();
          set({ isInitialized: true });
          return;
        }
        if (session && !IS_WEB && !token) {
          // Signed in according to saved state, but the credential is gone
          await clearSessionLocal();
        } else if (!session) {
          await clearToken();
          set({ profiles: [], likesYou: [] });
        }
        set({ isInitialized: true });

        // Check the stored session with the server in the background so the UI isn't
        // blocked while a sleeping free-tier backend wakes up.
        if (get().session) void verifySession();
      },

      fetchDiscoveryProfiles: async (throwOnError = false) => {
        const { isDemo } = get();
        const isLive = isLiveSession(get());
        if (isDemo) {
          set({
            profiles: DEMO_PROFILES,
            discoveryLoading: false,
            discoveryError: null,
            discoveryNextCursor: null,
            discoveryHasMore: false,
          });
          return;
        }
        if (!isLive) {
          set({
            profiles: [],
            swipes: [],
            discoveryLoading: false,
            discoveryError: null,
            discoveryNextCursor: null,
            discoveryHasMore: false,
          });
          return;
        }

        const revision = connectionRevision;
        const request = ++discoveryRequest;
        const { demoDiscoveryFilters, user } = get();
        set({ discoveryLoading: true, discoveryError: null });
        const params = new URLSearchParams({ paginate: "1" });
        if (demoDiscoveryFilters && user?.is_demo) {
          for (const [k, v] of new URLSearchParams(filterQuery(demoDiscoveryFilters)).entries()) {
            params.set(k, v);
          }
        }
        try {
          const data = await apiJson<
            | Profile[]
            | { items: Profile[]; next_cursor: string | null; has_more: boolean }
          >(`/api/profiles/discovery?${params.toString()}`);
          if (revision === connectionRevision && request === discoveryRequest && get().user?.id === user?.id) {
            const items = Array.isArray(data) ? data : data.items;
            const nextCursor = Array.isArray(data) ? null : data.next_cursor;
            const hasMore = Array.isArray(data) ? false : Boolean(data.has_more);
            set({
              profiles: items.map(withMedia),
              discoveryLoading: false,
              discoveryError: null,
              discoveryNextCursor: nextCursor,
              discoveryHasMore: hasMore,
            });
          }
        } catch (e) {
          if (revision === connectionRevision && request === discoveryRequest) {
            set({
              discoveryLoading: false,
              discoveryError: e instanceof Error ? e.message : "Could not load recommendations.",
            });
          }
          if (throwOnError) throw e;
          console.error("Failed to fetch discovery profiles:", e);
        }
      },

      loadMoreDiscoveryProfiles: async () => {
        const { isDemo, discoveryLoading, discoveryHasMore, discoveryNextCursor, demoDiscoveryFilters, user } = get();
        if (isDemo || !isLiveSession(get()) || discoveryLoading || !discoveryHasMore || !discoveryNextCursor) return;

        const revision = connectionRevision;
        const request = ++discoveryRequest;
        set({ discoveryLoading: true, discoveryError: null });
        const params = new URLSearchParams({ paginate: "1", cursor: discoveryNextCursor });
        if (demoDiscoveryFilters && user?.is_demo) {
          for (const [k, v] of new URLSearchParams(filterQuery(demoDiscoveryFilters)).entries()) {
            params.set(k, v);
          }
        }
        try {
          const data = await apiJson<{ items: Profile[]; next_cursor: string | null; has_more: boolean }>(
            `/api/profiles/discovery?${params.toString()}`
          );
          if (revision === connectionRevision && request === discoveryRequest && get().user?.id === user?.id) {
            set((state) => {
              const existing = new Set(state.profiles.map((p) => p.id));
              const incoming = data.items.map(withMedia).filter((p) => !existing.has(p.id));
              return {
                profiles: [...state.profiles, ...incoming],
                discoveryLoading: false,
                discoveryError: null,
                discoveryNextCursor: data.next_cursor,
                discoveryHasMore: Boolean(data.has_more),
              };
            });
          }
        } catch (e) {
          if (revision === connectionRevision && request === discoveryRequest) {
            set({
              discoveryLoading: false,
              discoveryError: e instanceof Error ? e.message : "Could not load more recommendations.",
            });
          }
        }
      },

      recordRecommendationImpression: (profile, rankPosition) => {
        const { isDemo, user } = get();
        if (isDemo || !user || !isLiveSession(get())) return;
        if (user.privacy_settings?.recommendation_personalization === false) return;
        const version = profile.recommendation_version || "content-v1";
        const day = new Date().toISOString().slice(0, 10);
        const eventKey = `imp:${version}:${profile.id}:${day}`;
        if (sentImpressionKeys.has(eventKey)) return;
        sentImpressionKeys.add(eventKey);
        void authFetch("/api/profiles/recommendation-events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            events: [
              {
                schema_version: "1",
                event_key: eventKey,
                event_type: "impression",
                candidate_id: profile.id,
                recommendation_version: version,
                rank_position: Math.max(0, Math.min(500, Math.floor(rankPosition))),
                compatibility_score:
                  typeof profile.compatibility_score === "number" ? profile.compatibility_score : null,
              },
            ],
          }),
        }).catch(() => {
          // Non-blocking telemetry: never interrupt discovery browsing
        });
      },

      fetchLikesYou: async () => {
        const { isDemo } = get();
        const isLive = isLiveSession(get());
        if (isDemo) {
          set({ likesYou: DEMO_LIKES_YOU });
          return;
        }
        if (!isLive) {
          set({ likesYou: [] });
          return;
        }

        const revision = connectionRevision;
        try {
          const res = await authFetch(`/api/profiles/likes-you`, {
          });
          const data = await res.json();
          if (res.ok && revision === connectionRevision) {
            set({ likesYou: (data as Profile[]).map(withMedia) });
          }
        } catch (e) {
          console.error("Failed to fetch likes-you profiles from Express:", e);
        }
      },

      fetchMatches: async () => {
        const isLive = isLiveSession(get());
        if (!isLive) return;

        // One request: matches + other user + last message + unread count.
        // Thread messages are loaded page by page when a chat is opened (loadThread).
        const revision = connectionRevision;
        try {
          const res = await authFetch(`/api/matches/conversations`, {
          });
          if (res.ok && revision === connectionRevision) {
            const matchesData: Match[] = await res.json();
            if (revision !== connectionRevision) return;
            const visibleIds = new Set(matchesData.map(match => match.id));
            for (const match of get().matches) {
              if (!visibleIds.has(match.id)) get().removeConnection(match.id, match.other_user?.id);
            }
            const { activeThreadId, closedMatches } = get();
            set({
              matches: matchesData.filter(match => !closedMatches.includes(match.id)).map((m) =>
                // The open thread is being read right now
                ({
                  ...m,
                  other_user: withMedia(m.other_user),
                  ...(m.id === activeThreadId ? { unread_count: 0 } : {}),
                })
              ),
            });
          }
        } catch (e) {
          console.error("Failed to fetch conversations:", e);
        }
      },

      signIn: async (email, password) => {
        return runExclusiveAuth(async () => {
          const data = await apiJson<{ token?: string; user: Profile }>("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ email: email.trim(), password }),
            retry: true,
          });
          await establishSession(data, isEligible(data.user));
          if (isEligible(data.user)) await get().fetchMatches();
          return true;
        });
      },

      signUp: async (email, password, name, birthdate, policies) => {
        return runExclusiveAuth(async () => {
          const data = await apiJson<{ token?: string; user: Profile }>("/api/auth/register", {
            method: "POST",
            body: JSON.stringify({ email: email.trim(), password, name: name.trim(), birthdate, accepted_policies: policies }),
          });
          await establishSession(data, isEligible(data.user));
          return true;
        });
      },

      refreshProfile: async () => {
        if (!isLiveSession(get())) return;
        const profile = await apiJson<Profile>("/api/auth/me");
        set({ user: withMedia(profile), profileSetupComplete: isEligible(profile) });
        if (isEligible(profile)) {
          get().getSocketConnection();
          await Promise.all([get().fetchMatches(), get().fetchDiscoveryProfiles(), get().fetchLikesYou(), get().fetchStories()]);
        }
      },

      signInWithGoogle: async () => {
        if (CONFIG_ERROR) throw new ApiError(CONFIG_ERROR, "config");
        if (IS_WEB) {
          throw new Error("Google sign-in is not available on the web version yet. Please use email and password.");
        }
        return runExclusiveAuth(async () => {
          // 1. PKCE: only the challenge goes to the server now; the verifier stays here until the exchange.
          const { verifier, challenge } = await makePkce();
          const redirectUrl = Linking.createURL("auth-callback");
          const { url } = await apiJson<{ url: string }>(
            `/api/auth/google/url?redirect_uri=${encodeURIComponent(redirectUrl)}&code_challenge=${challenge}&code_challenge_method=S256`
          );

          const result = await WebBrowser.openAuthSessionAsync(url, redirectUrl);
          if (result.type !== "success" || !result.url) return false;

          // 2. The redirect carries ONLY a short-lived one-time code (or an error), never a token or a profile.
          const parsed = Linking.parse(result.url);
          const error = parsed.queryParams?.error;
          if (typeof error === "string") throw new Error(GOOGLE_ERRORS[error] || "Google sign-in failed.");
          const code = parsed.queryParams?.code;
          if (typeof code !== "string") return false;

          // 3. Trade the code (plus the PKCE verifier) for the real session.
          const data = await apiJson<{ token?: string; user: Profile }>("/api/auth/oauth/exchange", {
            method: "POST",
            body: JSON.stringify({ code, code_verifier: verifier }),
          });
          await establishSession(data, isEligible(data.user));
          if (isEligible(data.user)) await get().fetchMatches();
          return true;
        });
      },

      // Offline demo: explicitly chosen, local only, never mixes with a real account.
      enterDemoMode: async () => {
        resetRealtime();
        await clearToken();
        set({
          isDemo: true,
          token: null,
          user: DEMO_USER,
          session: true,
          profileSetupComplete: true,
          activeMatch: null,
          threads: {},
          activeThreadId: null,
          swipes: [],
          matches: [],
          messages: [],
          profiles: DEMO_PROFILES,
          likesYou: DEMO_LIKES_YOU,
        });
      },

      getLiveDemoStatus: async () => {
        if (CONFIG_ERROR) return { enabled: false, personas: [] };
        return apiJson<LiveDemoStatus>("/api/auth/demo/status", { retry: true });
      },

      signInLiveDemo: persona => establishLiveDemo("/api/auth/demo", { persona }),
      joinLiveDemo: invite => establishLiveDemo("/api/auth/demo/join", { invite }),
      resetLiveDemo: () => establishLiveDemo("/api/auth/demo/reset"),
      expireLiveDemo: async () => {
        if (!get().user?.is_demo || authInFlight) return;
        await clearSessionLocal(true);
      },

      // Uploads a picked photo to the backend, which stores it in the database.
      // Returns a full URL to show and to save on the profile. Without a backend
      // (offline demo) the photo stays on this device.
      uploadPhoto: async (asset) => {
        const isLive = isLiveSession(get());
        if (!isLive) return asset.uri;

        const data = asset.base64 || (asset.uri.startsWith("data:") ? asset.uri : null);
        if (!data) throw new Error("Could not read the selected photo.");

        const res = await authFetch(`/api/images`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `Upload failed (${res.status})`);
        return resolveMediaUrl(body.url);
      },

      completeSetup: async (profileData) => {
        const { user } = get();
        const isLive = isLiveSession(get());
        if (!user) return;

        const updatedUser = { ...user, ...profileData };

        if (isLive) {
          try {
            const res = await authFetch(`/api/auth/complete-setup`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify(profileData),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "Profile update failed");
            
            // Completion is decided by the server (eligibility), never by this call succeeding.
            set({
              user: withMedia(data.user),
              profileSetupComplete: isEligible(data.user),
            });
          } catch (e) {
            console.error("Failed to save the profile:", e);
            throw e;
          }
        } else {
          set({
            user: updatedUser,
            profileSetupComplete: true,
          });
        }

        // Refetch discovery profiles matching new preference settings
        await get().fetchDiscoveryProfiles();
      },

      signOut: async () => {
        const wasLive = isLiveSession(get());
        const { user } = get();
        // Ask the server to clear the web cookie (native just discards its token).
        // Never let a network failure keep the user signed in locally.
        if (wasLive) {
          await unregisterCurrentPushDevice();
          try {
            await authFetch("/api/auth/logout", { method: "POST" });
          } catch (e) {
            console.warn("Logout request failed; signing out locally", e);
          }
        }
        await clearSessionLocal();
        // A browser has no secure storage and may be shared, so the keys go too. The recovery code brings them back.
        if (wasLive && IS_WEB && user) await forgetKeys(user.id, false).catch(e => console.warn("Could not remove the encryption keys", e));
      },

      // Changes the password on the server. Every OTHER device is signed out; this one gets
      // a fresh session (web: new cookie; native: new token saved to secure storage).
      changePassword: async (current, next) => {
        if (!isLiveSession(get())) throw new Error("Sign in with a real account to change its password.");
        const data = await apiJson<{ token?: string }>("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({ current_password: current, new_password: next }),
        });
        if (!IS_WEB) {
          if (!data.token) throw new ApiError("The server did not return a new session. Please sign in again.", "parse");
          await saveToken(data.token);
          set({ token: data.token });
        }
        // The old socket used the old session: reconnect with the new one
        disconnectSocket();
        get().getSocketConnection();
      },

      createQuickMatch: async (profile) => {
        const { user } = get();
        const isLive = isLiveSession(get());
        if (!user) return { success: false, error: "Not signed in" };

        if (isLive) {
          try {
            const res = await authFetch(`/api/matches/quick`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ profile_id: profile.id }),
            });
            const data = await res.json();
            if (res.ok) {
              set((state) => {
                const matchExists = state.matches.some((m) => m.id === data.id);
                if (matchExists) return {};
                return { matches: [{ ...data, other_user: withMedia(data.other_user) }, ...state.matches] };
              });
              // Connect socket to match room
              const socket = get().getSocketConnection();
              if (socket) {
                socket.emit("join_room", data.id);
              }
              return { success: true };
            }
            return { success: false, error: data.error || "Could not start a chat with this profile" };
          } catch (e) {
            console.error("Backend quick match creation failed", e);
            return { success: false, error: "Could not start a chat with this profile" };
          }
        } else {
          // Fallback to local memory mock match
          const newMatch: Match = {
            id: `match-quick-${Date.now()}`,
            user_a: user.id,
            user_b: profile.id,
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 86400000).toISOString(),
            other_user: profile,
          };
          set((state) => {
            const matchExists = state.matches.some((m) => m.user_b === profile.id);
            if (matchExists) return {};
            return { matches: [newMatch, ...state.matches] };
          });
          return { success: true };
        }
      },

      recordSwipe: async (swipeeId, direction, message) => {
        const { user, profiles } = get();
        const isLive = isLiveSession(get());
        if (!user) return;

        // Locked before anything is recorded, so a note that cannot be locked sends nothing.
        const target = message ? [...profiles, ...get().likesYou].find(p => p.id === swipeeId) : undefined;
        if (isLive && message && !target) throw new Error("This profile is no longer available.");
        const note = isLive && message && target ? sealNote(user.id, target, target.name, message) : undefined;

        const newSwipe: Swipe = {
          id: Math.random().toString(),
          swiper_id: user.id,
          swipee_id: swipeeId,
          direction,
          created_at: new Date().toISOString(),
        };

        set((state) => ({
          swipes: [...state.swipes, newSwipe],
        }));

        if (isLive) {
          try {
            const rankIdx = profiles.findIndex((p) => p.id === swipeeId);
            const rankedProfile = rankIdx >= 0 ? profiles[rankIdx] : undefined;
            const res = await authFetch(`/api/swipes`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                swipee_id: swipeeId,
                direction,
                message: note,
                encrypted: !!note,
                ...(rankedProfile?.recommendation_version
                  ? { recommendation_version: rankedProfile.recommendation_version }
                  : {}),
                ...(rankIdx >= 0 ? { rank_position: rankIdx } : {}),
                ...(typeof rankedProfile?.compatibility_score === "number"
                  ? { compatibility_score: rankedProfile.compatibility_score }
                  : {}),
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "Recording swipe failed");

            if (data.activeMatch) {
              set((state) => ({
                matches: [data.activeMatch.match, ...state.matches],
                activeMatch: { ...data.activeMatch, profile: withMedia(data.activeMatch.profile) },
              }));
              // Connect socket to the match room
              const socket = get().getSocketConnection();
              if (socket) {
                socket.emit("join_room", data.activeMatch.match.id);
              }
            }
            await get().fetchDiscoveryProfiles();
            await get().fetchLikesYou();
          } catch (e) {
            console.error("Express swipe insert failure", e);
            if (note) {
              // Offer the profile again, with the member's newest key
              set((state) => ({ swipes: state.swipes.filter((s) => s.id !== newSwipe.id) }));
              void get().fetchDiscoveryProfiles();
              throw new Error("Your message was not sent. Please try again.");
            }
          }
        } else {
          // Mock Match Logic: 60% chance of a match if they "like" or "super" a mock profile
          if (direction === "like" || direction === "super") {
            const matches = get().matches;
            const alreadyMatched = matches.some((m) => m.user_b === swipeeId || m.user_a === swipeeId);
            if (alreadyMatched) return;

            const shouldMatch = Math.random() < 0.6;
            if (shouldMatch) {
              const matchedProfile = profiles.find((p) => p.id === swipeeId);
              if (matchedProfile) {
                const newMatch: Match = {
                  id: `match-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
                  user_a: user.id,
                  user_b: swipeeId,
                  created_at: new Date().toISOString(),
                  expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
                  other_user: matchedProfile,
                };
                
                set((state) => ({
                  matches: [newMatch, ...state.matches],
                  activeMatch: { match: newMatch, profile: matchedProfile },
                }));
              }
            }
          }
        }
      },


      clearActiveMatch: () => set({ activeMatch: null }),

      resetSwipes: async () => {
        const isLive = isLiveSession(get());
        if (isLive) {
          try {
            await authFetch(`/api/swipes/reset`, {
              method: "POST",
            });
          } catch (e) {
            console.error("Backend reset swipes failure", e);
          }
        }
        set({ swipes: [], activeMatch: null });
        await get().fetchDiscoveryProfiles();
      },

      sendMessage: async (matchId, body, kind = "text", media, replyToMessageId = null) => {
        const { user } = get();
        const isLive = isLiveSession(get());
        const text = body.trim();
        if (!user || !text) return;

        const clientId = generateClientId();
        const address = { match_id: matchId, sender_id: user.id, kind, client_id: clientId };
        const partner = get().matches.find((m) => m.id === matchId)?.other_user;
        if (isLive && !partner) throw new Error("This conversation is not available right now.");
        const sealedBody = isLive && partner ? sealMessage(address, partner, partner.name, text) : text;
        const createdAt = new Date().toISOString();
        const optimistic: Message = {
          id: `local-${clientId}`,
          ...address,
          // Locked straight away, so plaintext is NEVER written to persistent storage
          ...(isLive && partner ? { body: sealedBody, encrypted: true } : { body: text }),
          media_id: kind === "image" ? (media?.id ?? null) : null,
          voice_note_id: kind === "voice" ? (media?.id ?? null) : null,
          voice_duration_ms: kind === "voice" ? (media?.durationMs ?? null) : null,
          reply_to_message_id: replyToMessageId ?? null,
          reactions: [],
          edit_version: 0,
          ...(kind === "image" || kind === "voice"
            ? { expires_at: media?.expiresAt || new Date(Date.now() + MEDIA_LIFETIME_MS).toISOString() }
            : {}),
          created_at: createdAt,
          status: isLive ? "pending" : "sent",
        };

        // Show it immediately; enqueue encrypted copy into durable outbox before sending
        get().receiveMessage(optimistic);

        if (isLive) {
          set((state) => ({
            outbox: enqueueEncryptedOutbox(state.outbox, {
              client_id: clientId,
              match_id: matchId,
              sender_id: user.id,
              body: sealedBody,
              encrypted: true,
              kind,
              media_id: kind === "image" ? (media?.id ?? null) : null,
              voice_note_id: kind === "voice" ? (media?.id ?? null) : null,
              voice_duration_ms: kind === "voice" ? (media?.durationMs ?? null) : null,
              reply_to_message_id: replyToMessageId ?? null,
              created_at: createdAt,
              status: "pending",
              last_error: null,
            }),
          }));
          get().emitTypingStop(matchId);
          await get().flushOutbox(false);
          return;
        }

        // Offline demo mode only (clearly labeled local demo): simulate a reply
        setTimeout(() => {
          const match = get().matches.find((m) => m.id === matchId);
          const partnerName = match?.other_user?.name || "Match";
          get().receiveMessage({
            id: `msg-reply-${Date.now()}`,
            match_id: matchId,
            sender_id: match?.user_b === user.id ? match.user_a : match?.user_b || "partner-id",
            body: `Hey! Thanks for messaging in offline demo mode (${partnerName}).`,
            kind: "text",
            reactions: [],
            edit_version: 0,
            created_at: new Date().toISOString(),
          });
        }, 1200);
      },

      retryMessage: async (clientId) => {
        const msg = get().messages.find((m) => m.client_id === clientId);
        const queued = get().outbox.find((o) => o.client_id === clientId);
        if (!msg && !queued) return;
        if (msg && msg.status !== "failed" && msg.status !== "pending") return;
        set((state) => ({
          outbox: queued
            ? updateOutboxStatus(state.outbox, clientId, "pending", null)
            : msg && msg.encrypted && msg.client_id
              ? enqueueEncryptedOutbox(state.outbox, {
                  client_id: msg.client_id,
                  match_id: msg.match_id,
                  sender_id: msg.sender_id,
                  body: msg.body,
                  encrypted: true,
                  kind: msg.kind,
                  media_id: msg.media_id ?? null,
                  reply_to_message_id: msg.reply_to_message_id ?? null,
                  created_at: msg.created_at,
                  status: "pending",
                  last_error: null,
                })
              : state.outbox,
          messages: state.messages.map((m) =>
            m.client_id === clientId ? { ...m, status: "pending" as MessageStatus } : m
          ),
        }));
        await get().flushOutbox(false);
      },

      flushOutbox: async (includeFailed = false) => {
        if (!isLiveSession(get())) return;
        for (let guard = 0; guard < 100; guard++) {
          const batch = selectNextDeliverable(get().outbox, includeFailed);
          if (batch.length === 0) break;
          await Promise.all(
            batch.map(async (entry) => {
              set((state) => ({
                outbox: updateOutboxStatus(state.outbox, entry.client_id, "sending", null),
                messages: state.messages.map((m) =>
                  m.client_id === entry.client_id && !isServerId(m.id) ? { ...m, status: "sending" as MessageStatus } : m
                ),
              }));
              await postOutboxEntry(entry);
            })
          );
        }
      },

      editMessage: async (matchId, messageId, newText) => {
        const trimmed = newText.trim();
        if (!trimmed) throw new Error("Message text cannot be empty.");
        const { user, messages, matches } = get();
        const existing = messages.find((m) => m.match_id === matchId && m.id === messageId);
        if (!user || !existing) throw new Error("Message not found.");
        if (existing.deleted_at) throw new Error("Deleted messages cannot be edited.");

        if (!isLiveSession(get())) {
          set((s) => ({
            messages: s.messages.map((m) =>
              m.id === messageId
                ? { ...m, body: trimmed, edited_at: new Date().toISOString(), edit_version: (m.edit_version ?? 0) + 1 }
                : m
            ),
          }));
          return;
        }

        const partner = matches.find((m) => m.id === matchId)?.other_user;
        if (!partner || !existing.client_id) throw new Error("This message cannot be edited right now.");
        const currentVersion = existing.edit_version ?? 0;
        const nextVersion = currentVersion + 1;
        const sealedBody = sealMessageEdit(
          { ...existing, client_id: existing.client_id },
          nextVersion,
          partner,
          partner.name,
          trimmed
        );
        const updated = await apiJson<Message>(`/api/matches/${matchId}/messages/${messageId}`, {
          method: "PATCH",
          body: JSON.stringify({ body: sealedBody, encrypted: true, expected_version: currentVersion }),
        });
        get().receiveMessage(updated);
      },

      deleteMessage: async (matchId, messageId) => {
        const applyTombstone = (deletedAt: string, deletedBy: string) => {
          set((state) => {
            const messages = state.messages.map((m) =>
              m.id === messageId && m.match_id === matchId
                ? { ...m, body: "", encrypted: false, media_id: null, deleted_at: deletedAt, deleted_by: deletedBy, pinned_at: null, pinned_by: null, reactions: [] }
                : m
            );
            const matches = state.matches.map((m) =>
              m.id === matchId && m.last_message?.id === messageId
                ? { ...m, last_message: { ...m.last_message, body: "", encrypted: false, deleted_at: deletedAt, deleted_by: deletedBy } }
                : m
            );
            return { messages, matches };
          });
        };

        if (!isLiveSession(get())) {
          applyTombstone(new Date().toISOString(), get().user?.id ?? "");
          return;
        }
        const data = await apiJson<{ deleted_at: string; deleted_by: string }>(`/api/matches/${matchId}/messages/${messageId}`, {
          method: "DELETE",
        });
        applyTombstone(data.deleted_at, data.deleted_by);
      },

      setMessageReaction: async (matchId, messageId, emoji) => {
        const me = get().user?.id;
        if (!me) return;
        const apply = (updatedAt: string) => {
          set((state) => ({
            messages: state.messages.map((m) => {
              if (m.id !== messageId || m.match_id !== matchId || m.deleted_at) return m;
              const others = (m.reactions ?? []).filter((r) => r.user_id !== me);
              return { ...m, reactions: [...others, { user_id: me, emoji, updated_at: updatedAt }] };
            }),
          }));
        };
        apply(new Date().toISOString());
        if (!isLiveSession(get())) return;
        const data = await apiJson<{ updated_at: string }>(`/api/matches/${matchId}/messages/${messageId}/reaction`, {
          method: "PUT",
          body: JSON.stringify({ emoji }),
        });
        apply(data.updated_at);
      },

      removeMessageReaction: async (matchId, messageId) => {
        const me = get().user?.id;
        if (!me) return;
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === messageId && m.match_id === matchId
              ? { ...m, reactions: (m.reactions ?? []).filter((r) => r.user_id !== me) }
              : m
          ),
        }));
        if (!isLiveSession(get())) return;
        await apiJson(`/api/matches/${matchId}/messages/${messageId}/reaction`, { method: "DELETE" });
      },

      pinMessage: async (matchId, messageId) => {
        const me = get().user?.id ?? "";
        const apply = (pinnedAt: string, pinnedBy: string) => {
          set((state) => ({
            messages: state.messages.map((m) => {
              if (m.match_id !== matchId) return m;
              if (m.id === messageId) return { ...m, pinned_at: pinnedAt, pinned_by: pinnedBy };
              return m.pinned_at ? { ...m, pinned_at: null, pinned_by: null } : m;
            }),
          }));
        };
        if (!isLiveSession(get())) {
          apply(new Date().toISOString(), me);
          return;
        }
        const data = await apiJson<{ pinned_at: string; pinned_by: string }>(`/api/matches/${matchId}/messages/${messageId}/pin`, {
          method: "POST",
        });
        apply(data.pinned_at, data.pinned_by);
      },

      unpinMessage: async (matchId, messageId) => {
        set((state) => ({
          messages: state.messages.map((m) =>
            m.match_id === matchId && m.id === messageId ? { ...m, pinned_at: null, pinned_by: null } : m
          ),
        }));
        if (!isLiveSession(get())) return;
        await apiJson(`/api/matches/${matchId}/messages/${messageId}/pin`, { method: "DELETE" });
      },

      emitTypingStart: (matchId) => {
        if (!isLiveSession(get()) || !matchId) return;
        const now = Date.now();
        if (now - (lastTypingSentAt[matchId] ?? 0) < 1000) return;
        lastTypingSentAt[matchId] = now;
        socketConnection?.emit("typing:start", { match_id: matchId });
      },

      emitTypingStop: (matchId) => {
        if (!isLiveSession(get()) || !matchId) return;
        delete lastTypingSentAt[matchId];
        socketConnection?.emit("typing:stop", { match_id: matchId });
      },

      // Single entry point for every message: optimistic, HTTP response, socket push, mock reply.
      // De-duplicates by server id or client_id, keeps the chat list's last message and
      // unread count in sync.
      removeConnection: (matchId, userId) => {
        connectionRevision++;
        if (matchId) {
          delete lastReadSent[matchId];
          clearPartnerTyping(matchId);
        }
        set((state) => {
          const threads = { ...state.threads };
          if (matchId) delete threads[matchId];
          return {
            threads,
            outbox: matchId ? state.outbox.filter((o) => o.match_id !== matchId) : state.outbox,
            closedMatches: matchId && !state.closedMatches.includes(matchId) ? [...state.closedMatches, matchId] : state.closedMatches,
            matches: state.matches.filter(match => match.id !== matchId),
            messages: state.messages.filter(message => message.match_id !== matchId),
            activeMatch: state.activeMatch?.match.id === matchId ? null : state.activeMatch,
            activeThreadId: state.activeThreadId === matchId ? null : state.activeThreadId,
            profiles: state.profiles.filter(profile => profile.id !== userId),
            likesYou: state.likesYou.filter(profile => profile.id !== userId),
            stories: state.stories.filter(story => story.user_id !== userId),
          };
        });
      },

      receiveMessage: (message) => {
        if (get().closedMatches.includes(message.match_id)) return;
        set((state) => {
          const me = state.user?.id;
          const idx = state.messages.findIndex((m) => sameMessage(m, message));
          let messages: Message[];
          let isNew = false;

          if (idx === -1) {
            messages = [...state.messages, message];
            isNew = true;
          } else {
            const existing = state.messages[idx];
            const merged = mergeMessageSafely(existing, message, me);
            if (merged === existing) return {};
            messages = [...state.messages];
            messages[idx] = merged;
          }

          const outbox = isServerId(message.id) && message.client_id
            ? markOutboxDelivered(state.outbox, message.client_id)
            : state.outbox;

          const fromOther = message.sender_id !== me;
          const matches = state.matches.map((m) => {
            if (m.id !== message.match_id) return m;
            const countsAsUnread = isNew && fromOther && state.activeThreadId !== m.id;
            return {
              ...m,
              last_message: newerOf(m.last_message, message),
              unread_count: countsAsUnread ? (m.unread_count ?? 0) + 1 : m.unread_count,
            };
          });

          return { messages, matches, outbox };
        });
      },

      loadMessagesForMatch: (matchId) => {
        return get().messages.filter((m) => m.match_id === matchId);
      },

      // Loads the newest page of a thread and merges it with what we have locally
      loadThread: async (matchId) => {
        const { threads } = get();
        if (get().closedMatches.includes(matchId)) return;
        const accountId = get().user?.id;
        const isLive = isLiveSession(get());
        if (!isLive) {
          set({ threads: { ...threads, [matchId]: { loaded: true, loading: false, hasMore: false } } });
          return;
        }
        if (threads[matchId]?.loading) return;
        set((s) => ({
          threads: { ...s.threads, [matchId]: { ...(s.threads[matchId] ?? { loaded: false, hasMore: true }), loading: true } },
        }));

        try {
          const res = await authFetch(
            `/api/matches/${matchId}/messages?limit=${THREAD_PAGE_SIZE}`
          );
          if (get().user?.id !== accountId) return;
          if (res.status === 403 || res.status === 404) {
            get().removeConnection(matchId);
            return;
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const page: Message[] = await res.json();
          if (get().user?.id !== accountId || get().closedMatches.includes(matchId)) return;

          set((s) => {
            // Keep unconfirmed local messages; replace server messages for this thread
            const keep = s.messages.filter((m) => m.match_id !== matchId || !isServerId(m.id));
            const pending = keep.filter((m) => !page.some((p) => sameMessage(p, m)));
            const threadState = s.threads[matchId];
            return {
              messages: [...pending, ...page],
              threads: {
                ...s.threads,
                [matchId]: {
                  loaded: true,
                  loading: false,
                  // Keep "has older" knowledge if we'd already paged further back
                  hasMore: threadState?.loaded ? threadState.hasMore || page.length === THREAD_PAGE_SIZE : page.length === THREAD_PAGE_SIZE,
                },
              },
            };
          });
        } catch (e) {
          if (get().user?.id !== accountId) return;
          console.error("Failed to load thread:", e);
          set((s) => ({ threads: { ...s.threads, [matchId]: { loaded: true, loading: false, hasMore: s.threads[matchId]?.hasMore ?? false } } }));
        }
      },

      loadOlderMessages: async (matchId) => {
        const { threads, messages } = get();
        if (get().closedMatches.includes(matchId)) return;
        const accountId = get().user?.id;
        const isLive = isLiveSession(get());
        const thread = threads[matchId];
        if (!isLive || !thread?.hasMore || thread.loading) return;

        const oldest = messages
          .filter((m) => m.match_id === matchId && isServerId(m.id))
          .reduce<number | null>((min, m) => (min === null || (m.id as number) < min ? (m.id as number) : min), null);
        if (oldest === null) return;

        set((s) => ({ threads: { ...s.threads, [matchId]: { ...thread, loading: true } } }));
        try {
          const res = await authFetch(
            `/api/matches/${matchId}/messages?limit=${THREAD_PAGE_SIZE}&before=${oldest}`
          );
          if (get().user?.id !== accountId) return;
          if (res.status === 403 || res.status === 404) {
            get().removeConnection(matchId);
            return;
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const page: Message[] = await res.json();
          if (get().user?.id !== accountId || get().closedMatches.includes(matchId)) return;
          set((s) => ({
            messages: [...page.filter((p) => !s.messages.some((m) => sameMessage(m, p))), ...s.messages],
            threads: { ...s.threads, [matchId]: { loaded: true, loading: false, hasMore: page.length === THREAD_PAGE_SIZE } },
          }));
        } catch (e) {
          if (get().user?.id !== accountId) return;
          console.error("Failed to load older messages:", e);
          set((s) => ({ threads: { ...s.threads, [matchId]: { ...thread, loading: false } } }));
        }
      },

      // Marks everything the other person sent in this thread as read
      markThreadRead: async (matchId) => {
        const { user, messages } = get();
        const isLive = isLiveSession(get());
        if (!user) return;

        set((s) => ({
          matches: s.matches.map((m) => (m.id === matchId && m.unread_count ? { ...m, unread_count: 0 } : m)),
        }));
        if (!isLive) return;

        const newest = messages
          .filter((m) => m.match_id === matchId && isServerId(m.id) && m.sender_id !== user.id)
          .reduce((max, m) => Math.max(max, m.id as number), 0);
        if (!newest || newest <= (lastReadSent[matchId] ?? 0)) return;

        lastReadSent[matchId] = newest;
        try {
          await authFetch(`/api/matches/${matchId}/read`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ last_read_message_id: newest }),
          });
        } catch (e) {
          lastReadSent[matchId] = 0; // Try again next time
          console.error("Failed to mark thread read:", e);
        }
      },

      setActiveThread: (matchId) => set({ activeThreadId: matchId }),

      getSocketConnection: () => {
        // Real-time messaging only opens for members the server says are eligible.
        if (!isLiveSession(get()) || CONFIG_ERROR || !get().profileSetupComplete) {
          disconnectSocket();
          return null;
        }

        let conn = socketConnection;
        if (!conn) {
          conn = io(BACKEND_URL, {
            reconnection: true,
            reconnectionDelayMax: 10000,
            // Called on every (re)connect attempt. Web gets a fresh single-use ticket
            // (its session lives in an HttpOnly cookie); native sends its access token.
            auth: (cb) => {
              if (IS_WEB) {
                fetchSocketTicket()
                  .then((ticket) => cb({ ticket }))
                  .catch(() => cb({}));
              } else {
                cb({ token: get().token });
              }
            },
          });
          socketConnection = conn;

          // The server puts every socket in its user's personal room, so there are
          // no per-match rooms to join. On (re)connect, catch up on anything missed.
          conn.on("connect", () => {
            const me = get().user;
            // Another device may have changed the key while this one was away.
            if (me) void useEncryption.getState().start(me.id, !!me.is_demo);
            // Also re-check private photos: a "stopped sharing" event may have been missed while offline.
            set(state => ({ socketConnected: true, privatePhotosRevision: state.privatePhotosRevision + 1 }));
            get().fetchMatches();
            void get().fetchDiscoveryProfiles();
            void get().fetchLikesYou();
            void get().fetchStories();
            const open = get().activeThreadId;
            if (open) get().loadThread(open);
            // Flush any encrypted messages queued while offline in strict FIFO order
            void get().flushOutbox(true);
          });

          conn.on("disconnect", reason => {
            set({ socketConnected: false });
            if (reason === "io server disconnect") void get().expireLiveDemo();
          });
          conn.on("demo_ended", () => { void get().expireLiveDemo(); });
          conn.on("connection_removed", ({ match_id }: { match_id: string | null }) => {
            const state = get();
            const target = state.matches.find(match => match.id === match_id)?.other_user?.id;
            state.removeConnection(match_id ?? undefined, target);
            void Promise.all([state.fetchMatches(), state.fetchDiscoveryProfiles(), state.fetchLikesYou(), state.fetchStories()]);
          });
          conn.on("encryption_key_changed", ({ user_id }: { user_id: string }) => {
            const me = get().user;
            if (me?.id === user_id) void useEncryption.getState().start(me.id, !!me.is_demo);
            else void get().fetchMatches();
          });
          conn.on("private_photos_changed", () => { set(state => ({ privatePhotosRevision: state.privatePhotosRevision + 1 })); });
          conn.on("stories_changed", () => { void get().fetchStories(); });
          conn.on("media_expired", (event: { match_id: string }) => {
            get().expireMedia();
            void get().fetchMatches();
            if (get().activeThreadId === event.match_id) void get().loadThread(event.match_id);
          });

          conn.on("new_message", (message: Message) => {
            if (conn !== socketConnection) return;
            if (get().closedMatches.includes(message.match_id)) return;
            clearPartnerTyping(message.match_id);
            get().receiveMessage(message);
            // Reading the thread right now: tell the sender it's been seen
            if (get().activeThreadId === message.match_id) {
              get().markThreadRead(message.match_id);
              return;
            }
            const me = get().user;
            if (me && message.sender_id !== me.id) {
              const match = get().matches.find((m) => m.id === message.match_id);
              const notifStore = useNotificationStore.getState();
              const { prefs } = notifStore.getAccountState(me.id);
              let preview = message.kind === "image" ? "Sent you a photo" : "Sent you a new message";
              if (prefs.showMessagePreview && message.kind !== "image") {
                const { keys, trusted } = useEncryption.getState();
                const plain = readMessage({ keys, trusted }, message, me.id, match?.other_user);
                if (plain) preview = plain;
              }
              notifStore.pushLiveNotification(me.id, {
                notificationId: `notif-msg-${message.id}`,
                type: "message",
                title: match?.other_user?.name || "New Message",
                body: preview,
                avatar: match?.other_user?.photos?.[0],
                matchId: message.match_id,
              });
            }
          });

          conn.on("messages_read", (evt: { match_id: string; user_id: string; last_read_message_id: number }) => {
            set((state) => ({
              matches: state.matches.map((m) => {
                if (m.id !== evt.match_id) return m;
                if (evt.user_id === state.user?.id) return { ...m, unread_count: 0 }; // Read on another device
                return {
                  ...m,
                  other_last_read_message_id: Math.max(m.other_last_read_message_id ?? 0, evt.last_read_message_id),
                };
              }),
            }));
          });

          conn.on("message_updated", (message: Message) => {
            if (conn !== socketConnection || get().closedMatches.includes(message.match_id)) return;
            get().receiveMessage(message);
          });

          conn.on("message_deleted", (evt: { match_id: string; message_id: number; deleted_at: string; deleted_by: string }) => {
            if (conn !== socketConnection || get().closedMatches.includes(evt.match_id)) return;
            set((state) => ({
              messages: state.messages.map((m) =>
                m.match_id === evt.match_id && m.id === evt.message_id
                  ? { ...m, body: "", encrypted: false, media_id: null, deleted_at: evt.deleted_at, deleted_by: evt.deleted_by, pinned_at: null, pinned_by: null, reactions: [] }
                  : m
              ),
              matches: state.matches.map((m) =>
                m.id === evt.match_id && m.last_message?.id === evt.message_id
                  ? { ...m, last_message: { ...m.last_message, body: "", encrypted: false, deleted_at: evt.deleted_at, deleted_by: evt.deleted_by } }
                  : m
              ),
            }));
          });

          conn.on("message_reaction", (evt: { match_id: string; message_id: number; user_id: string; emoji: string | null; action: "set" | "removed"; updated_at?: string }) => {
            if (conn !== socketConnection || get().closedMatches.includes(evt.match_id)) return;
            set((state) => ({
              messages: state.messages.map((m) => {
                if (m.match_id !== evt.match_id || m.id !== evt.message_id || m.deleted_at) return m;
                const others = (m.reactions ?? []).filter((r) => r.user_id !== evt.user_id);
                if (evt.action === "removed" || !evt.emoji) return { ...m, reactions: others };
                return { ...m, reactions: [...others, { user_id: evt.user_id, emoji: evt.emoji, updated_at: evt.updated_at }] };
              }),
            }));
          });

          conn.on("message_pinned", (evt: { match_id: string; message_id: number; pinned_at: string | null; pinned_by: string | null }) => {
            if (conn !== socketConnection || get().closedMatches.includes(evt.match_id)) return;
            set((state) => ({
              messages: state.messages.map((m) => {
                if (m.match_id !== evt.match_id) return m;
                if (m.id === evt.message_id) return { ...m, pinned_at: evt.pinned_at, pinned_by: evt.pinned_by };
                if (evt.pinned_at && m.pinned_at) return { ...m, pinned_at: null, pinned_by: null };
                return m;
              }),
            }));
          });

          conn.on("typing:start", (evt: { match_id: string; user_id: string; expires_in_ms?: number }) => {
            if (conn !== socketConnection || !evt?.match_id || evt.user_id === get().user?.id) return;
            if (get().closedMatches.includes(evt.match_id)) return;
            if (typingExpireTimers[evt.match_id]) clearTimeout(typingExpireTimers[evt.match_id]);
            set((state) => ({ typingByMatch: { ...state.typingByMatch, [evt.match_id]: true } }));
            const ttl = Math.min(Math.max(evt.expires_in_ms ?? 5500, 1000), 10000);
            typingExpireTimers[evt.match_id] = setTimeout(() => clearPartnerTyping(evt.match_id), ttl);
          });

          conn.on("typing:stop", (evt: { match_id: string; user_id: string }) => {
            if (conn !== socketConnection || !evt?.match_id) return;
            clearPartnerTyping(evt.match_id);
          });

          bindCallSocket(conn);

          // A match came online / went offline (sent only to their matches)
          conn.on("status_change", (evt: { userId: string; is_online: boolean }) => {
            set((state) => ({
              matches: state.matches.map((m) =>
                m.other_user?.id === evt.userId ? { ...m, other_user: { ...m.other_user, is_online: evt.is_online } } : m
              ),
            }));
          });

          // A match was created (possibly by the other person): refresh the list
          conn.on("match_created", async (evt?: { match_id?: string }) => {
            const existingIds = new Set(get().matches.map((m) => m.id));
            await get().fetchMatches();
            const me = get().user;
            if (!me || conn !== socketConnection) return; // Signed out while the list was loading
            const created = evt?.match_id
              ? get().matches.find((m) => m.id === evt.match_id)
              : get().matches.find((m) => !existingIds.has(m.id));
            if (created && get().activeMatch?.match.id !== created.id) {
              useNotificationStore.getState().pushLiveNotification(me.id, {
                notificationId: `notif-match-${created.id}`,
                type: "match",
                title: created.other_user?.name || "New Match!",
                body: "You matched! Tap to start chatting.",
                avatar: created.other_user?.photos?.[0],
                matchId: created.id,
              });
            }
          });

          // Someone liked your profile: refresh Likes You and notify in real time
          conn.on("like_received", async (evt?: { from_user_id?: string; direction?: string }) => {
            await get().fetchLikesYou();
            const me = get().user;
            if (!me || conn !== socketConnection) return;
            const liker = evt?.from_user_id
              ? get().likesYou.find((p) => p.id === evt.from_user_id)
              : undefined;
            useNotificationStore.getState().pushLiveNotification(me.id, {
              notificationId: liker ? `notif-like-${liker.id}` : undefined,
              type: "like",
              title: liker?.name || "New Like",
              body: evt?.direction === "super" ? "Super-liked your profile!" : "Liked your profile!",
              avatar: liker?.photos?.[0],
            });
          });
        }

        return socketConnection;
      },

      // The app came back to the foreground (or the network returned): reconnect the
      // socket if the OS dropped it, and catch up on anything missed meanwhile.
      resumeConnection: async () => {
        get().expireMedia();
        if (!isLiveSession(get())) return;
        const conn = get().getSocketConnection();
        if (conn && !conn.connected) conn.connect();
        await get().fetchMatches();
        await get().fetchStories();
        const open = get().activeThreadId;
        if (open) await get().loadThread(open);
        await get().flushOutbox(true);
        void useCallStore.getState().syncActiveCallFromServer();
      },

      fetchStories: async () => {
        get().expireMedia();
        if (!isLiveSession(get())) return;
        const accountId = get().user?.id;
        const revision = connectionRevision;
        try {
          const stories = await apiJson<Story[]>("/api/stories");
          if (revision === connectionRevision && get().user?.id === accountId && isLiveSession(get())) set({ stories: stories.filter(story => isMediaActive(story)).map(story => ({ ...story, user_avatar: resolveMediaUrl(story.user_avatar) })) });
        } catch (error) { console.warn("Could not refresh statuses", error); }
      },

      expireMedia: () => set(state => {
        const messages = state.messages.filter(message => (message.kind !== "image" && message.kind !== "voice") || isMediaActive(message));
        return {
          stories: state.stories.filter(story => isMediaActive(story)),
          messages,
          matches: state.matches.map(match => (match.last_message?.kind === "image" || match.last_message?.kind === "voice") && !isMediaActive(match.last_message)
            ? { ...match, last_message: messages.filter(message => message.match_id === match.id).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || null } : match),
        };
      }),

      addStory: async (mediaUrl: string, mediaType: "image" | "video") => {
        const { user } = get();
        if (!user) throw new Error("Sign in to add a status.");
        let newStory: Story;
        if (isLiveSession(get())) {
          const media = await uploadEphemeralMedia(mediaUrl, mediaType, "story");
          newStory = await apiJson<Story>("/api/stories", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ media_id: media.id }) });
          newStory.user_avatar = resolveMediaUrl(newStory.user_avatar);
        } else {
          newStory = {
            id: `story-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
            user_id: user.id, user_name: user.name || "My Story", user_avatar: user.photos?.[0] || "",
            media_url: mediaUrl, media_type: mediaType, created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + MEDIA_LIFETIME_MS).toISOString(),
          };
        }
        if (get().user?.id === user.id) set(state => ({ stories: [newStory, ...state.stories.filter(story => story.id !== newStory.id && isMediaActive(story))] }));
      },

      deleteStory: async (storyId: string) => {
        if (isLiveSession(get())) await apiJson(`/api/stories/${storyId}`, { method: "DELETE" });
        set(state => ({ stories: state.stories.filter(story => story.id !== storyId) }));
      },
    }),
    {
      name: "dateza-app-storage",
      storage: createJSONStorage(() => AsyncStorage),
      merge: (saved, current) => {
        const cached = saved as Partial<AppState> | undefined;
        if (cached?.user?.is_demo || cached?.user?.id.startsWith("demo-") || peekTabToken()) return current;
        return { ...current, ...cached };
      },
      // Prevent trying to serialize the live socket connection reference
      partialize: (state) => state.user?.is_demo ? {
        user: null, session: false, profileSetupComplete: false, isDemo: false,
        swipes: [], matches: [], messages: [], outbox: [], stories: [],
      } : ({
        user: state.user,
        session: state.session,
        profileSetupComplete: state.profileSetupComplete,
        isDemo: state.isDemo,
        // threads / activeThreadId / typingByMatch are session-only
        swipes: state.swipes,
        matches: state.matches,
        messages: state.messages,
        // Persist ONLY encrypted outbox items (never plaintext drafts)
        outbox: state.outbox.filter((o) => o.encrypted === true),
        stories: state.stories,
      }),
    }
  )
);

configureApi({
  // Web: read the tab token directly too, so requests made before initializeStore finishes
  // (e.g. a chat screen opened by reloading the page) still carry this tab's demo session.
  getToken: () => useAppStore.getState().token ?? peekTabToken(),
  // The server rejected our session (expired / revoked): drop it and show the sign-in flow
  onUnauthorized: () => {
    const state = useAppStore.getState();
    if (state.user?.is_demo) void state.expireLiveDemo();
    else if (isLiveSession(state)) void clearSessionLocal();
  },
});

// Sends (or re-sends) an encrypted outbox entry to the backend. The client_id makes retries safe:
// the server returns the stored copy instead of creating a duplicate.
async function postOutboxEntry(entry: OutboxEntry, mayRetry = true): Promise<void> {
  const markFailed = (reason?: string) =>
    useAppStore.setState((state) => ({
      outbox: updateOutboxStatus(state.outbox, entry.client_id, "failed", reason ?? "Send failed"),
      messages: state.messages.map((m) =>
        m.client_id === entry.client_id && !isServerId(m.id) ? { ...m, status: "failed" as MessageStatus } : m
      ),
    }));

  if (!isLiveSession(useAppStore.getState())) {
    markFailed("Offline");
    return;
  }

  try {
    const msgStub: Message = {
      id: `local-${entry.client_id}`,
      client_id: entry.client_id,
      match_id: entry.match_id,
      sender_id: entry.sender_id,
      body: entry.body,
      encrypted: true,
      kind: entry.kind,
      media_id: entry.media_id ?? null,
      reply_to_message_id: entry.reply_to_message_id ?? null,
      created_at: entry.created_at,
    };
    const body = lockedForNow(msgStub);
    const res = await authFetch(`/api/matches/${entry.match_id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body,
        kind: entry.kind,
        client_id: entry.client_id,
        encrypted: true,
        media_id: entry.media_id ?? undefined,
        voice_note_id: entry.voice_note_id ?? undefined,
        reply_to_message_id: entry.reply_to_message_id ?? undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.code === "key_changed" && mayRetry) {
      const { user, fetchMatches } = useAppStore.getState();
      if (user) await useEncryption.getState().start(user.id, !!user.is_demo);
      await fetchMatches();
      return postOutboxEntry(entry, false);
    }
    if (!res.ok) throw new Error(data.error || `Send failed (${res.status})`);
    const state = useAppStore.getState();
    if (state.user?.id === entry.sender_id) state.receiveMessage({ ...data, status: "sent" });
  } catch (e) {
    console.error("Send message failed:", e);
    markFailed(e instanceof Error ? e.message : "Send failed");
  }
}

// The message as the server will accept it now. One that waited while a key changed (or was written by an older version of
// the app) is locked again with the current keys. Throws if that is not possible; it is never sent unlocked.
function lockedForNow(msg: Message): string {
  const partner = useAppStore.getState().matches.find((m) => m.id === msg.match_id)?.other_user;
  if (!partner || !msg.client_id) throw new Error("This conversation is not available right now.");
  if (msg.encrypted && usesCurrentKeys(msg.body, partner)) return msg.body;
  const text = readMessage(useEncryption.getState(), msg, msg.sender_id, partner);
  if (text === null) throw new Error("This message can no longer be opened on this device.");
  return sealMessage({ ...msg, client_id: msg.client_id }, partner, partner.name, text);
}
