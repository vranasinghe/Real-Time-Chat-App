import React, { useCallback, useMemo, useState } from "react";
import { View, Text, Pressable, ScrollView, Image, StyleSheet, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";
import { Search } from "lucide-react-native";
import { useAppStore, Match, Message } from "@/lib/store";
import { useReadMessage } from "@/lib/e2ee/hooks";
import { EncryptionReminder } from "@/components/EncryptionNotice";
import Animated, { FadeInDown, FadeInRight, LinearTransition } from "react-native-reanimated";


type FilterTab = "All" | "Unread";

export default function ConversationsScreen() {
  // Fine-grained selectors avoid re-rendering Chats on unrelated discovery/story/profile updates
  const matches = useAppStore((s) => s.matches);
  const messages = useAppStore((s) => s.messages);
  const typingByMatch = useAppStore((s) => s.typingByMatch);
  const user = useAppStore((s) => s.user);
  const fetchMatches = useAppStore((s) => s.fetchMatches);
  const readMessage = useReadMessage();
  const [activeTab, setActiveTab] = useState<FilterTab>("All");

  // Live updates arrive over the socket; refreshing on focus also covers missed events
  useFocusEffect(
    useCallback(() => {
      fetchMatches();
    }, [fetchMatches])
  );

  // Server-provided last message (live backend) or the newest local one (demo / just sent)
  const getLastMessage = useCallback(
    (matchId: string): Message | null => {
      const match = matches.find((m) => m.id === matchId);
      const local = messages.filter((m) => m.match_id === matchId);
      const newestLocal = local.length ? local[local.length - 1] : null;
      const fromServer = match?.last_message ?? null;
      if (!fromServer) return newestLocal;
      if (!newestLocal) return fromServer;
      return new Date(newestLocal.created_at).getTime() >= new Date(fromServer.created_at).getTime()
        ? newestLocal
        : fromServer;
    },
    [matches, messages]
  );

  const handleMatchClick = useCallback((match: Match) => {
    router.push({ pathname: "/chat-thread", params: { matchId: match.id } });
  }, []);

  /* Memoize derived conversation list and new-match bubbles to keep tab transitions smooth */
  const { realChats, newMatches } = useMemo(() => {
    const seenUserIds = new Set<string>();
    const chats: {
      id: string;
      name: string;
      image: string;
      lastMsg: string;
      isTyping: boolean;
      isOnline: boolean;
      isOutgoing: boolean;
      unread: number;
      time: string;
      matchRef: Match;
    }[] = [];

    const matchesWithLastMsg = matches
      .filter((m) => getLastMessage(m.id))
      .map((match) => ({ match, last: getLastMessage(match.id)! }))
      .sort((a, b) => new Date(b.last.created_at).getTime() - new Date(a.last.created_at).getTime());

    for (const item of matchesWithLastMsg) {
      const otherUserId = item.match.other_user?.id;
      if (otherUserId) {
        if (seenUserIds.has(otherUserId)) continue;
        seenUserIds.add(otherUserId);
      }

      const isOutgoing = item.last.sender_id === user?.id;
      const isPartnerTyping = !!typingByMatch[item.match.id];
      const previewBody = isPartnerTyping
        ? "Typing…"
        : item.last.deleted_at
          ? "Message deleted"
          : (isOutgoing ? "You: " : "") +
            (item.last.kind === "image"
              ? "Photo"
              : item.last.kind === "voice"
                ? "Voice message"
                : readMessage(item.last, item.match.other_user) ?? "Locked message");
      chats.push({
        id: item.match.id,
        name: item.match.other_user?.name ?? "Match",
        image: item.match.other_user?.photos[0] ?? "",
        lastMsg: previewBody,
        isTyping: isPartnerTyping,
        isOnline: item.match.other_user?.is_online ?? false,
        isOutgoing,
        unread: item.match.unread_count ?? 0,
        time: new Date(item.last.created_at).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
        matchRef: item.match,
      });
    }

    const fresh: Match[] = [];
    const seenNewUserIds = new Set<string>();
    for (const match of matches) {
      if (getLastMessage(match.id)) continue;
      const otherUserId = match.other_user?.id;
      if (otherUserId) {
        if (seenNewUserIds.has(otherUserId) || seenUserIds.has(otherUserId)) continue;
        seenNewUserIds.add(otherUserId);
      }
      fresh.push(match);
    }
    return { realChats: chats, newMatches: fresh };
  }, [matches, getLastMessage, user?.id, typingByMatch, readMessage]);

  const filteredChats =
    activeTab === "Unread"
      ? realChats.filter((c) => c.unread > 0)
      : realChats;

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>

        {/* ── Header ── */}
        <View style={styles.headerRow}>
          <Text style={styles.header}>Chats</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Search downloaded messages"
            onPress={() => router.push("/search")}
            style={styles.searchBtn}
          >
            <Search size={19} color="#FFFFFF" />
          </Pressable>
        </View>
        <EncryptionReminder />

        {/* ── Horizontal active-user story bubbles ── */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={Platform.OS === "web"}
          style={styles.storyScroll}
          contentContainerStyle={styles.storyContent}
        >
          {newMatches.map((match, index) => (
            <Animated.View
              key={match.id}
              entering={FadeInRight.delay(index * 60).springify()}
            >
              <Pressable
                onPress={() => handleMatchClick(match)}
                style={styles.storyItem}
              >
                <View style={styles.storyAvatarWrap}>
                  {match.other_user?.photos[0] ? (
                    <Image source={{ uri: match.other_user.photos[0] }} style={styles.storyAvatar} />
                  ) : (
                    <View style={[styles.storyAvatar, { backgroundColor: "#1B1035", alignItems: "center", justifyContent: "center" }]}>
                      <Text style={{ color: "#FFFFFF" }}>U</Text>
                    </View>
                  )}
                  {match.other_user?.is_online && <View style={styles.storyOnlineDot} />}
                </View>
                <Text style={styles.storyName}>{match.other_user?.name}</Text>
              </Pressable>
            </Animated.View>
          ))}
          {newMatches.length === 0 && (
            <View style={{ justifyContent: "center", paddingLeft: 10 }}>
              <Text style={{ color: "#9A8FB8", fontSize: 13, fontFamily: "Inter_400Regular" }}>
                No new matches yet.
              </Text>
            </View>
          )}
        </ScrollView>

        {/* ── Filter tabs: All / Unread ── */}
        <View style={styles.tabRow}>
          {(["All", "Unread"] as FilterTab[]).map((tab) => (
            <Pressable
              key={tab}
              onPress={() => setActiveTab(tab)}
              style={[styles.tabBtn, activeTab === tab && styles.tabBtnActive]}
            >
              <Text
                style={[
                  styles.tabTxt,
                  activeTab === tab && styles.tabTxtActive,
                ]}
              >
                {tab}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* ── Chat list ── */}
        <ScrollView
          showsVerticalScrollIndicator={Platform.OS === "web"}
          style={styles.chatList}
          contentContainerStyle={{ paddingBottom: 110 }}
        >
          {filteredChats.map((chat, idx) => (
            <Animated.View
              key={`${chat.id}-${idx}`}
              entering={FadeInDown.delay(idx * 50).springify()}
              layout={LinearTransition.springify()}
            >
              <Pressable
                onPress={() => {
                  if (chat.matchRef) handleMatchClick(chat.matchRef);
                }}
                style={styles.chatRow}
              >
                {/* Avatar */}
                <View style={styles.avatarWrap}>
                  {chat.image ? (
                    <Image
                      source={{ uri: chat.image }}
                      style={styles.avatar}
                    />
                  ) : (
                    <View style={[styles.avatar, styles.avatarPlaceholder]} />
                  )}
                  {chat.isOnline && <View style={styles.onlineDot} />}
                </View>

                {/* Text info */}
                <View style={styles.chatInfo}>
                  <Text style={styles.chatName}>{chat.name}</Text>
                  <Text style={[styles.chatPreview, chat.isTyping && styles.chatPreviewTyping]} numberOfLines={1}>
                    {chat.lastMsg}
                  </Text>
                </View>

                {/* Right side: time + unread badge */}
                <View style={styles.chatMeta}>
                  <Text style={styles.chatTime}>{chat.time}</Text>
                  {chat.unread > 0 && (
                    <View style={styles.unreadBadge}>
                      <Text style={styles.unreadTxt}>
                        {chat.unread > 9 ? "9+" : chat.unread}
                      </Text>
                    </View>
                  )}
                </View>
              </Pressable>
            </Animated.View>
          ))}

          {filteredChats.length === 0 && (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyTxt}>No conversations yet.</Text>
            </View>
          )}
        </ScrollView>

      </View>
    </SafeAreaView>
  );
}

/* ─────────── Styles ─────────── */
const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#0E0720",
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 16,
  },

  /* Header */
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 20,
  },
  header: {
    color: "#FFFFFF",
    fontSize: 30,
    fontFamily: "SpaceGrotesk_700Bold",
  },
  searchBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
  },

  /* Stories */
  storyScroll: { flexGrow: 0, marginBottom: 20 },
  storyContent: { paddingRight: 8 },
  storyItem: { alignItems: "center", marginRight: 18 },
  storyAvatarWrap: { position: "relative", marginBottom: 6 },
  storyAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#2A2044",
  },
  storyOnlineDot: {
    position: "absolute",
    bottom: 2,
    right: 2,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: "#22C55E",
    borderWidth: 2,
    borderColor: "#0E0720",
  },
  storyName: {
    color: "#9A8FB8",
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },

  /* Filter tabs */
  tabRow: {
    flexDirection: "row",
    backgroundColor: "#1B1035",
    borderRadius: 999,
    padding: 4,
    marginBottom: 18,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 999,
    alignItems: "center",
  },
  tabBtnActive: {
    backgroundColor: "#7C5CFF",
  },
  tabTxt: {
    color: "#9A8FB8",
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  tabTxtActive: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
  },

  /* Chat list */
  chatList: { flex: 1 },
  chatRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.04)",
  },

  /* Avatar */
  avatarWrap: { position: "relative", marginRight: 14 },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#2A2044",
  },
  avatarPlaceholder: { backgroundColor: "#2A2044" },
  onlineDot: {
    position: "absolute",
    bottom: 2,
    right: 2,
    width: 13,
    height: 13,
    borderRadius: 7,
    backgroundColor: "#22C55E",
    borderWidth: 2.5,
    borderColor: "#0E0720",
  },

  /* Chat info */
  chatInfo: { flex: 1, paddingRight: 8 },
  chatName: {
    color: "#FFFFFF",
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    marginBottom: 3,
  },
  chatPreview: {
    color: "#9A8FB8",
    fontSize: 13,
    fontFamily: "Inter_400Regular",
  },
  chatPreviewTyping: {
    color: "#C7B8FF",
    fontFamily: "Inter_500Medium",
  },

  /* Meta: time + badge */
  chatMeta: { alignItems: "flex-end", gap: 4 },
  chatTime: {
    color: "#9A8FB8",
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },
  unreadBadge: {
    backgroundColor: "#7C5CFF",
    borderRadius: 999,
    minWidth: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  unreadTxt: {
    color: "#FFFFFF",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
  },

  /* Empty */
  emptyWrap: {
    alignItems: "center",
    paddingTop: 60,
  },
  emptyTxt: {
    color: "#9A8FB8",
    fontSize: 14,
    fontFamily: "Inter_400Regular",
  },
});
