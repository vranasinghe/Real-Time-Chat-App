import React, { useMemo, useState } from "react";
import { View, Text, Pressable, TextInput, ScrollView, Image } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { ArrowLeft, Lock, MessageSquare, Search, X } from "lucide-react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useAppStore } from "@/lib/store";
import { useReadMessage } from "@/lib/e2ee/hooks";
import { searchLocalMessages } from "@/lib/messageSearch";

export default function SearchScreen() {
  const { matches, messages, user } = useAppStore();
  const readMessage = useReadMessage();
  const [searchQuery, setSearchQuery] = useState("");
  const routerHook = useRouter();

  const handleBack = () => {
    if (routerHook.canGoBack()) {
      routerHook.back();
    } else {
      routerHook.replace("/(tabs)/chat");
    }
  };

  const trimmed = searchQuery.trim().toLowerCase();

  const matchingConversations = useMemo(() => {
    const items = matches.map((m) => ({
      id: m.id,
      name: m.other_user?.name || "Match",
      avatar: m.other_user?.photos?.[0],
      city: m.other_user?.city ?? null,
    }));
    if (!trimmed) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(trimmed) ||
        (item.city && item.city.toLowerCase().includes(trimmed))
    );
  }, [matches, trimmed]);

  const localMessageSearch = useMemo(
    () => searchLocalMessages(searchQuery, matches, messages, readMessage),
    [searchQuery, matches, messages, readMessage]
  );

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      {/* Header */}
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-white/5">
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
          className="w-10 h-10 rounded-full items-center justify-center active:bg-white/5"
        >
          <ArrowLeft size={24} color="#FFFFFF" />
        </Pressable>
        <Text className="text-white font-display font-bold text-lg text-center flex-1 pr-10">
          Search Chats
        </Text>
        <View className="w-10" />
      </View>

      <ScrollView
        className="flex-1 px-4 py-4"
        contentContainerStyle={{ paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Real Native/Web Input Field */}
        <View className="flex-row items-center bg-bg-surface border border-white/10 px-4 py-3.5 rounded-2xl mb-3">
          <Search size={18} color="#7C5CFF" />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search matches or downloaded messages…"
            placeholderTextColor="#9A8FB8"
            className="text-white font-sans text-[15px] ml-3.5 flex-1 p-0"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {searchQuery ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setSearchQuery("")}
              hitSlop={10}
            >
              <X size={18} color="#9A8FB8" />
            </Pressable>
          ) : null}
        </View>

        {/* Explicit On-Device Scope Notice */}
        <View className="flex-row items-start bg-bg-surface/40 border border-white/5 rounded-xl px-3.5 py-2.5 mb-5">
          <Lock size={14} color="#C7B8FF" style={{ marginTop: 2 }} />
          <Text className="text-text-secondary font-sans text-[12px] leading-4 ml-2 flex-1">
            Private on-device search covers only downloaded messages this device can decrypt. Open a conversation and scroll up to load older history.
          </Text>
        </View>

        {/* Decrypted Message Matches */}
        {trimmed ? (
          <View className="mb-6">
            <View className="flex-row items-center justify-between mb-3">
              <Text className="text-text-secondary font-display text-[13px] font-bold uppercase tracking-wider">
                Messages ({localMessageSearch.results.length})
              </Text>
              <Text className="text-text-secondary font-sans text-[11px]">
                Searched {localMessageSearch.searchedMessageCount} decrypted
                {localMessageSearch.lockedSkippedCount > 0 ? ` · ${localMessageSearch.lockedSkippedCount} locked` : ""}
              </Text>
            </View>

            {localMessageSearch.results.map((hit, idx) => (
              <Animated.View
                key={`${hit.matchId}-${hit.messageId}`}
                entering={FadeInDown.delay(Math.min(idx, 8) * 35).springify()}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    routerHook.push({
                      pathname: "/chat-thread",
                      params: { matchId: hit.matchId, focusMessageId: String(hit.messageId) },
                    })
                  }
                  className="bg-bg-surface/40 border border-white/5 p-3.5 rounded-2xl mb-2.5 active:opacity-85"
                >
                  <View className="flex-row items-center justify-between mb-1">
                    <View className="flex-row items-center flex-1 pr-2">
                      <MessageSquare size={14} color="#7C5CFF" />
                      <Text className="text-white font-sans font-semibold text-[14px] ml-2" numberOfLines={1}>
                        {hit.partnerName}
                      </Text>
                    </View>
                    <Text className="text-text-secondary font-sans text-[11px]">
                      {new Date(hit.createdAt).toLocaleDateString()}
                    </Text>
                  </View>
                  <Text className="text-text-secondary font-sans text-[13px] leading-5" numberOfLines={2}>
                    {hit.senderId === user?.id ? "You: " : ""}
                    {hit.snippet}
                  </Text>
                </Pressable>
              </Animated.View>
            ))}

            {localMessageSearch.results.length === 0 ? (
              <View className="py-6 items-center">
                <Text className="text-text-secondary font-sans text-[13px] text-center">
                  No downloaded messages match &ldquo;{searchQuery.trim()}&rdquo;.
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Conversations / Matches */}
        <Text className="text-text-secondary font-display text-[13px] font-bold uppercase tracking-wider mb-3">
          Conversations ({matchingConversations.length})
        </Text>

        {matchingConversations.map((item, index) => (
          <Animated.View
            key={item.id}
            entering={FadeInDown.delay(Math.min(index, 8) * 35).springify()}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => routerHook.push({ pathname: "/chat-thread", params: { matchId: item.id } })}
              className="flex-row items-center bg-bg-surface/35 border border-white/5 p-3.5 rounded-2xl mb-2.5 active:opacity-85"
            >
              <View className="w-11 h-11 rounded-full border border-white/10 overflow-hidden items-center justify-center bg-bg-surface mr-3.5">
                {item.avatar ? (
                  <Image source={{ uri: item.avatar }} className="w-full h-full object-cover" />
                ) : (
                  <Text className="text-white font-sans font-semibold">
                    {item.name.slice(0, 1).toUpperCase()}
                  </Text>
                )}
              </View>
              <View className="flex-1">
                <Text className="text-white font-sans font-medium text-[15px]" numberOfLines={1}>
                  {item.name}
                </Text>
                {item.city ? (
                  <Text className="text-text-secondary font-sans text-[12px]" numberOfLines={1}>
                    {item.city}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          </Animated.View>
        ))}

        {matchingConversations.length === 0 ? (
          <View className="py-10 items-center justify-center">
            <Text className="text-text-secondary font-sans text-center text-[13px]">
              {trimmed ? "No conversations match your query." : "No conversations to search yet."}
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
