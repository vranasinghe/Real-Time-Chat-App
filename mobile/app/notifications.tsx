import React, { useMemo, useState } from "react";
import { View, Text, ScrollView, Pressable, Image } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import {
  ArrowLeft,
  Bell,
  BellOff,
  CheckCheck,
  Heart,
  MessageSquare,
  Settings,
  UserCheck,
  X,
} from "lucide-react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useAppStore } from "@/lib/store";
import { useReadMessage } from "@/lib/e2ee/hooks";
import {
  buildAccountNotifications,
  useNotificationStore,
  type DerivedNotification,
} from "@/lib/notificationStore";

type FilterKey = "all" | "unread" | "match" | "message" | "like";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "match", label: "Matches" },
  { key: "message", label: "Messages" },
  { key: "like", label: "Likes" },
];

export default function NotificationsScreen() {
  const { matches, messages, likesYou, user } = useAppStore();
  const readMessage = useReadMessage();
  const [filter, setFilter] = useState<FilterKey>("all");

  const accountId = user?.id;
  const accountState = useNotificationStore((s) => s.getAccountState(accountId));
  const markRead = useNotificationStore((s) => s.markRead);
  const dismissNotification = useNotificationStore((s) => s.dismissNotification);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)");
    }
  };

  const allNotifs = useMemo(
    () =>
      buildAccountNotifications({
        user,
        matches,
        messages,
        likesYou,
        readMessage,
        accountState,
      }),
    [user, matches, messages, likesYou, readMessage, accountState]
  );

  const unreadIds = useMemo(
    () => allNotifs.filter((n) => n.unread).map((n) => n.id),
    [allNotifs]
  );

  const visibleNotifs = useMemo(() => {
    if (filter === "all") return allNotifs;
    if (filter === "unread") return allNotifs.filter((n) => n.unread);
    return allNotifs.filter((n) => n.type === filter);
  }, [allNotifs, filter]);

  const nowMs = Date.now();
  const todayNotifs = visibleNotifs.filter((n) => nowMs - n.rawTime < 24 * 60 * 60 * 1000);
  const earlierNotifs = visibleNotifs.filter((n) => nowMs - n.rawTime >= 24 * 60 * 60 * 1000);

  const handleOpenNotification = (item: DerivedNotification) => {
    markRead(accountId, [item.id]);
    if ((item.type === "message" || item.type === "match") && item.matchId) {
      router.push({ pathname: "/chat-thread", params: { matchId: item.matchId } });
    } else if (item.type === "like") {
      router.push("/(tabs)/likes");
    }
  };

  const handleMarkAllRead = () => {
    if (unreadIds.length > 0) {
      markRead(accountId, unreadIds);
    }
  };

  const renderIcon = (type: DerivedNotification["type"]) => {
    switch (type) {
      case "match":
        return <UserCheck size={12} color="#7C5CFF" />;
      case "message":
        return <MessageSquare size={12} color="#7C5CFF" />;
      case "like":
        return <Heart size={12} color="#FF2E6E" fill="#FF2E6E" />;
      default:
        return null;
    }
  };

  const renderNotifRow = (item: DerivedNotification, index: number) => {
    return (
      <Animated.View
        key={item.id}
        entering={FadeInDown.delay(Math.min(index, 8) * 35).springify()}
        className="mb-3"
      >
        <Pressable
          onPress={() => handleOpenNotification(item)}
          className={`flex-row items-center justify-between p-4 rounded-2xl border ${
            item.unread
              ? "bg-primary/10 border-primary/30 active:bg-primary/15"
              : "bg-bg-surface/30 border-white/5 active:bg-bg-surface/55"
          }`}
          accessibilityRole="button"
          accessibilityLabel={`${item.title}: ${item.body}`}
        >
          <View className="flex-row items-center flex-1 pr-2">
            {/* Avatar + type badge */}
            <View className="relative mr-3.5">
              <View className="w-12 h-12 rounded-full border border-white/10 overflow-hidden items-center justify-center bg-bg-surface">
                {item.avatar ? (
                  <Image source={{ uri: item.avatar }} className="w-full h-full object-cover" />
                ) : (
                  <Text className="text-white font-bold">
                    {item.title.slice(0, 1).toUpperCase()}
                  </Text>
                )}
              </View>
              <View className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-bg-surface border border-white/10 items-center justify-center">
                {renderIcon(item.type)}
              </View>
            </View>

            {/* Title, body & time */}
            <View className="flex-1">
              <View className="flex-row items-center mb-0.5">
                {item.unread && <View className="w-2 h-2 rounded-full bg-like mr-2" />}
                <Text
                  numberOfLines={1}
                  className="text-white font-sans font-semibold text-[15px] flex-1"
                >
                  {item.title}
                </Text>
                <Text className="text-text-secondary font-sans text-[11px] ml-2">
                  {item.time}
                </Text>
              </View>
              <Text
                numberOfLines={2}
                className="text-text-secondary font-sans text-[13px] leading-5 pr-1"
              >
                {item.body}
              </Text>
            </View>
          </View>

          {/* Dismiss action */}
          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              dismissNotification(accountId, item.id);
            }}
            hitSlop={10}
            className="w-8 h-8 rounded-full items-center justify-center active:bg-white/10"
            accessibilityLabel="Dismiss notification"
          >
            <X size={16} color="#9A8FB8" />
          </Pressable>
        </Pressable>
      </Animated.View>
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      {/* Header */}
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
          {unreadIds.length > 0 && (
            <View className="ml-2 px-2 py-0.5 rounded-full bg-like">
              <Text className="text-white font-sans font-bold text-[11px]">
                {unreadIds.length > 99 ? "99+" : unreadIds.length}
              </Text>
            </View>
          )}
        </View>

        <View className="flex-row items-center gap-1">
          {unreadIds.length > 0 && (
            <Pressable
              onPress={handleMarkAllRead}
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

      {/* Quiet Mode Banner */}
      {accountState.prefs.quietMode && (
        <Pressable
          onPress={() => router.push("/profile/notifications")}
          className="mx-4 mt-3 px-4 py-2.5 rounded-xl bg-like/10 border border-like/25 flex-row items-center justify-between"
        >
          <View className="flex-row items-center flex-1">
            <BellOff size={15} color="#FF2E6E" />
            <Text className="text-white font-sans text-[12px] ml-2">
              Quiet Mode is on — live banners are paused.
            </Text>
          </View>
          <Text className="text-like font-sans font-semibold text-[12px] ml-2">Manage</Text>
        </Pressable>
      )}

      {/* Filter Tabs */}
      <View className="px-4 pt-3 pb-1">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => setFilter(f.key)}
                className={`px-3.5 py-1.5 rounded-full border ${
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

      <ScrollView
        className="flex-1 px-4 py-3"
        contentContainerStyle={{ paddingBottom: 40 }}
        showsVerticalScrollIndicator={false}
      >
        {todayNotifs.length > 0 && (
          <>
            <Text className="text-text-secondary font-display text-[13px] font-bold uppercase tracking-wider mb-3 mt-1 pl-1">
              Recent
            </Text>
            {todayNotifs.map((item, idx) => renderNotifRow(item, idx))}
          </>
        )}

        {earlierNotifs.length > 0 && (
          <>
            <Text className="text-text-secondary font-display text-[13px] font-bold uppercase tracking-wider mb-3 mt-5 pl-1">
              Earlier
            </Text>
            {earlierNotifs.map((item, idx) => renderNotifRow(item, idx + todayNotifs.length))}
          </>
        )}

        {visibleNotifs.length === 0 && (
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
                : "New matches, messages, and likes will appear here."}
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
