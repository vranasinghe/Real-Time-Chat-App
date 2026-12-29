import React, { useCallback, useEffect, useState } from "react";
import { View, Text, ScrollView, FlatList, Pressable, ActivityIndicator, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  ArrowLeft,
  Bell,
  BellOff,
  CheckCheck,
  Heart,
  Image as ImageIcon,
  MessageSquare,
  Phone,
  RefreshCw,
  Settings,
  Shield,
  UserCheck,
} from "lucide-react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useAppStore } from "@/lib/store";
import { useNotificationStore } from "@/lib/notificationStore";
import {
  fetchNotificationsPage,
  markAllServerNotificationsRead,
  markServerNotificationRead,
  type ServerNotification,
} from "@/lib/notificationsApi";
import { parseNotificationDeepLink, type ServerNotificationType } from "@/lib/notificationLinks";
import { useReducedMotion } from "@/lib/useReducedMotion";

type FilterKey = "all" | "unread" | "new_match" | "new_message" | "new_like" | "security_alert";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "new_match", label: "Matches" },
  { key: "new_message", label: "Messages" },
  { key: "new_like", label: "Likes" },
  { key: "security_alert", label: "Security" },
];

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

export default function NotificationsScreen() {
  const user = useAppStore((s) => s.user);
  const accountId = user?.id;
  const accountState = useNotificationStore((s) => s.getAccountState(accountId));
  const reducedMotion = useReducedMotion();

  const [filter, setFilter] = useState<FilterKey>("all");
  const [items, setItems] = useState<ServerNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (opts: { before?: string | null; append?: boolean } = {}) => {
      if (!user?.id) {
        setLoading(false);
        return;
      }
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const page = await fetchNotificationsPage({
          limit: 25,
          before: opts.before ?? null,
          unreadOnly: filter === "unread",
          type:
            filter !== "all" && filter !== "unread"
              ? (filter as ServerNotificationType)
              : null,
        });
        setUnreadCount(page.unread_count);
        setHasMore(page.has_more);
        setNextCursor(page.next_cursor);
        setItems((prev) =>
          opts.append
            ? [...prev, ...page.notifications.filter((n) => !prev.some((p) => p.id === n.id))]
            : page.notifications
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load notifications.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [user?.id, filter]
  );

  useEffect(() => {
    void loadPage({ append: false });
  }, [loadPage]);

  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handleOpenNotification = async (item: ServerNotification) => {
    if (!item.read_at) {
      setItems((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, read_at: new Date().toISOString() } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      void markServerNotificationRead(item.id).catch(() => {});
    }
    const target = parseNotificationDeepLink(item.deep_link, item.type, item.metadata);
    if (target.params) {
      router.push({ pathname: target.pathname as "/chat-thread", params: target.params });
    } else {
      router.push(target.pathname as "/notifications");
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    setItems((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() })));
    setUnreadCount(0);
    try {
      await markAllServerNotificationsRead();
    } catch {
      void loadPage({ append: false });
    }
  };

  const renderIcon = (type: ServerNotificationType) => {
    switch (type) {
      case "new_match":
        return <UserCheck size={16} color="#7C5CFF" />;
      case "new_message":
        return <MessageSquare size={16} color="#7C5CFF" />;
      case "new_like":
        return <Heart size={16} color="#FF2E6E" fill="#FF2E6E" />;
      case "private_photo_share":
        return <ImageIcon size={16} color="#C7B8FF" />;
      case "incoming_call":
      case "missed_call":
        return <Phone size={16} color="#34D399" />;
      case "security_alert":
      case "moderation_update":
        return <Shield size={16} color="#FF6B9A" />;
      default:
        return <Bell size={16} color="#9A8FB8" />;
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-white/5">
        <Pressable
          onPress={handleBack}
          hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
          className="w-10 h-10 rounded-full items-center justify-center active:bg-white/5"
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={24} color="#FFFFFF" />
        </Pressable>

        <View className="flex-row items-center flex-1 justify-center">
          <Text className="text-white font-display font-bold text-lg">Notifications</Text>
          {unreadCount > 0 && (
            <View className="ml-2 px-2 py-0.5 rounded-full bg-like">
              <Text className="text-white font-sans font-bold text-[11px]">
                {unreadCount > 99 ? "99+" : unreadCount}
              </Text>
            </View>
          )}
        </View>

        <View className="flex-row items-center gap-1">
          {unreadCount > 0 && (
            <Pressable
              onPress={() => void handleMarkAllRead()}
              hitSlop={8}
              className="w-9 h-9 rounded-full items-center justify-center active:bg-white/10"
              accessibilityLabel="Mark all notifications as read"
            >
              <CheckCheck size={20} color="#7C5CFF" />
            </Pressable>
          )}
          <Pressable
            onPress={() => router.push("/profile/notifications")}
            hitSlop={8}
            className="w-9 h-9 rounded-full items-center justify-center active:bg-white/10"
            accessibilityLabel="Notification settings"
          >
            <Settings size={20} color="#FFFFFF" />
          </Pressable>
        </View>
      </View>

      {accountState.prefs.quietMode && (
        <Pressable
          onPress={() => router.push("/profile/notifications")}
          className="mx-4 mt-3 px-4 py-2.5 rounded-xl bg-like/10 border border-like/25 flex-row items-center justify-between"
        >
          <View className="flex-row items-center flex-1">
            <BellOff size={15} color="#FF2E6E" />
            <Text className="text-white font-sans text-[12px] ml-2">
              Quiet Mode is on — push alerts are paused.
            </Text>
          </View>
          <Text className="text-like font-sans font-semibold text-[12px] ml-2">Manage</Text>
        </Pressable>
      )}

      <View className="px-4 pt-3 pb-1">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <Pressable
                key={f.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`Filter notifications: ${f.label}`}
                onPress={() => setFilter(f.key)}
                className={`px-3.5 py-2 rounded-full border ${
                  active
                    ? "bg-primary border-primary"
                    : "bg-bg-surface/40 border-white/10 active:bg-bg-surface/60"
                }`}
              >
                <Text
                  className={`font-sans text-[13px] font-medium ${
                    active ? "text-white" : "text-text-secondary"
                  }`}
                >
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {loading ? (
        <View className="flex-1 py-20 items-center" accessibilityLiveRegion="polite">
          <ActivityIndicator color="#7C5CFF" />
          <Text className="text-text-secondary font-sans text-[13px] mt-3">
            Loading notifications…
          </Text>
        </View>
      ) : error ? (
        <View className="flex-1 py-16 items-center px-6" accessibilityRole="alert" accessibilityLiveRegion="polite">
          <Text className="text-like font-sans text-center text-[14px] mb-3">{error}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading notifications"
            onPress={() => void loadPage({ append: false })}
            className="flex-row items-center bg-primary px-4 py-2.5 rounded-xl"
          >
            <RefreshCw size={15} color="#FFFFFF" />
            <Text className="text-white font-sans font-semibold text-[13px] ml-2">Retry</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          className="flex-1 px-4"
          contentContainerStyle={{ paddingTop: 12, paddingBottom: 40, flexGrow: items.length === 0 ? 1 : 0 }}
          showsVerticalScrollIndicator={false}
          initialNumToRender={15}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS !== "web"}
          ListEmptyComponent={
            <View className="flex-1 py-20 items-center justify-center px-6">
              <View className="w-14 h-14 rounded-full bg-bg-surface/60 border border-white/10 items-center justify-center mb-4">
                <Bell size={24} color="#9A8FB8" />
              </View>
              <Text className="text-white font-display font-bold text-base mb-1">
                {filter === "unread" ? "You're all caught up" : "No notifications yet"}
              </Text>
              <Text className="text-text-secondary font-sans text-center text-[13px] leading-5">
                {filter === "unread"
                  ? "All of your notifications have been read."
                  : "New matches, messages, likes, and security updates will appear here."}
              </Text>
            </View>
          }
          renderItem={({ item, index }) => {
            const unread = !item.read_at;
            return (
              <Animated.View
                entering={reducedMotion ? undefined : FadeInDown.delay(Math.min(index, 8) * 30).springify()}
                className="mb-3"
              >
                <Pressable
                  onPress={() => void handleOpenNotification(item)}
                  className={`flex-row items-center p-4 rounded-2xl border ${
                    unread
                      ? "bg-primary/10 border-primary/30 active:bg-primary/15"
                      : "bg-bg-surface/30 border-white/5 active:bg-bg-surface/55"
                  }`}
                  accessibilityRole="button"
                  accessibilityLabel={`${unread ? "Unread: " : ""}${item.title}: ${item.body}`}
                >
                  <View className="w-11 h-11 rounded-full bg-bg-surface border border-white/10 items-center justify-center mr-3.5">
                    {renderIcon(item.type)}
                  </View>
                  <View className="flex-1">
                    <View className="flex-row items-center mb-0.5">
                      {unread && <View className="w-2 h-2 rounded-full bg-like mr-2" />}
                      <Text
                        numberOfLines={1}
                        className="text-white font-sans font-semibold text-[15px] flex-1"
                      >
                        {item.title}
                      </Text>
                      <Text className="text-text-secondary font-sans text-[11px] ml-2">
                        {formatRelativeTime(item.created_at)}
                      </Text>
                    </View>
                    <Text
                      numberOfLines={2}
                      className="text-text-secondary font-sans text-[13px] leading-5"
                    >
                      {item.body}
                    </Text>
                  </View>
                </Pressable>
              </Animated.View>
            );
          }}
          ListFooterComponent={
            hasMore && nextCursor ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Load older notifications"
                disabled={loadingMore}
                onPress={() => void loadPage({ before: nextCursor, append: true })}
                className="mt-2 py-3 rounded-xl bg-bg-surface/40 border border-white/10 items-center"
              >
                {loadingMore ? (
                  <ActivityIndicator size="small" color="#7C5CFF" />
                ) : (
                  <Text className="text-white font-sans font-semibold text-[13px]">Load older notifications</Text>
                )}
              </Pressable>
            ) : null
          }
        />
      )}
    </SafeAreaView>
  );
}
