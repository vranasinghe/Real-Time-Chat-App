import React, { useState } from "react";
import { ActivityIndicator, View, Text, Pressable, ScrollView, TextInput } from "react-native";
import { Image } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Search, X, Compass, SlidersHorizontal, Sparkles } from "lucide-react-native";
import { DiscoveryFilterDialog } from "@/components/DiscoveryFilterDialog";
import { ProfileDetailsModal, profileAge } from "@/components/ProfileDetailsModal";
import { useAppStore, Profile } from "@/lib/store";
import Animated, { FadeInDown } from "react-native-reanimated";

export default function ExploreScreen() {
  const {
    profiles,
    user,
    recordSwipe,
    isDemo,
    discoveryLoading,
    discoveryError,
    discoveryHasMore,
    fetchDiscoveryProfiles,
    loadMoreDiscoveryProfiles,
  } = useAppStore();
  const [searchQuery, setSearchQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState<Profile | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const query = searchQuery.trim().toLowerCase();
  const filteredProfiles = profiles.filter((profile) =>
    profile.id !== user?.id &&
    [
      profile.name,
      profile.city,
      ...(profile.interests ?? []),
      ...(profile.recommendation_reasons ?? []),
    ].some((value) => value?.toLowerCase().includes(query))
  );

  const handleMessagePress = async (profile: Profile) => {
    setSelectedProfile(null);
    setActionNotice(null);
    const result = await useAppStore.getState().createQuickMatch(profile);
    if (result.success) {
      router.replace("/(tabs)/chat");
    } else {
      setActionNotice("You can chat once you've both liked each other. Try liking their profile first!");
    }
  };

  const handleLikePress = async (profile: Profile) => {
    setSelectedProfile(null);
    setActionNotice(null);
    await recordSwipe(profile.id, "like");
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <View className="flex-1 px-4 py-3">
        {/* Header */}
        <View className="mb-4 mt-2">
          <Text className="text-white text-3xl font-bold font-display tracking-tight mb-2">
            Explore
          </Text>
          <Text className="text-text-secondary text-sm font-sans">
            Ranked by reciprocal preferences and shared interests.
          </Text>
        </View>

        {/* Search Field */}
        <View className="flex-row items-center bg-bg-surface border border-white/5 px-4 py-3.5 rounded-2xl mb-4">
          <Search size={18} color="#9A8FB8" />
          <TextInput
            placeholder="Search name, city or interests"
            placeholderTextColor="#9A8FB8"
            value={searchQuery}
            onChangeText={setSearchQuery}
            className="text-white font-sans text-[15px] ml-3.5 flex-1 p-0"
            autoCapitalize="none"
          />
          {searchQuery ? (
            <Pressable onPress={() => setSearchQuery("")}>
              <X size={18} color="#9A8FB8" />
            </Pressable>
          ) : null}
        </View>

        {!isDemo && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowFilters(true)}
            className="flex-row self-start items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 mb-4"
          >
            <SlidersHorizontal size={17} color="#C7B8FF" />
            <Text className="text-white font-sans font-medium">Preferences & Filters</Text>
          </Pressable>
        )}

        {actionNotice ? (
          <View className="bg-primary/15 border border-primary/30 rounded-xl px-4 py-3 mb-4 flex-row items-center justify-between">
            <Text className="text-white font-sans text-[13px] flex-1 pr-2">{actionNotice}</Text>
            <Pressable onPress={() => setActionNotice(null)} hitSlop={8}>
              <X size={16} color="#9A8FB8" />
            </Pressable>
          </View>
        ) : null}

        {discoveryError ? (
          <View className="bg-like/15 border border-like/30 rounded-2xl p-4 mb-4">
            <Text className="text-like font-sans text-[13px] mb-2">{discoveryError}</Text>
            <Pressable
              onPress={() => void fetchDiscoveryProfiles()}
              className="self-start bg-primary px-4 py-2 rounded-full"
            >
              <Text className="text-white font-sans font-semibold text-[13px]">Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Grid of recommended profiles */}
        <ScrollView showsVerticalScrollIndicator={false} className="flex-1" contentContainerStyle={{ paddingBottom: 110 }}>
          {discoveryLoading && filteredProfiles.length === 0 ? (
            <View className="w-full py-20 items-center justify-center">
              <ActivityIndicator size="large" color="#7C5CFF" />
              <Text className="text-text-secondary font-sans text-center mt-3">
                Loading recommendations…
              </Text>
            </View>
          ) : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", width: "100%" }}>
              {filteredProfiles.map((profile, index) => {
                const score = profile.compatibility_score ?? profile.match_percent;
                const age = profile.age ?? profileAge(profile.birthdate);
                return (
                  <Animated.View
                    key={profile.id}
                    entering={FadeInDown.delay(Math.min(index, 8) * 45).springify()}
                    style={{ width: "48%", marginBottom: 16 }}
                  >
                    <Pressable
                      onPress={() => setSelectedProfile(profile)}
                      accessibilityRole="button"
                      accessibilityLabel={`View ${profile.name}'s full profile`}
                      className="w-full bg-bg-surface border border-white/5 rounded-3xl overflow-hidden active:opacity-90"
                    >
                      {/* Photo cover */}
                      <View style={{ aspectRatio: 1.0, width: "100%", position: "relative" }}>
                        {profile.photos?.[0] ? (
                          <Image
                            source={{ uri: profile.photos[0] }}
                            style={{ width: "100%", height: "100%", borderRadius: 0 }}
                            contentFit="cover"
                            contentPosition="top"
                          />
                        ) : (
                          <View className="flex-1 items-center justify-center bg-bg-surface">
                            <Compass size={24} color="#9A8FB8" />
                          </View>
                        )}
                        {typeof score === "number" && (
                          <View
                            style={{
                              position: "absolute",
                              top: 10,
                              left: 10,
                              backgroundColor: "rgba(14,7,32,0.78)",
                              borderWidth: 1,
                              borderColor: "rgba(124,92,255,0.45)",
                              paddingHorizontal: 9,
                              paddingVertical: 4,
                              borderRadius: 999,
                            }}
                          >
                            <Text className="text-white font-sans font-semibold text-[11px]">{score}% Match</Text>
                          </View>
                        )}
                      </View>

                      {/* Profile mini info + explainability */}
                      <View className="p-3">
                        <Text className="text-white font-bold font-sans text-base" numberOfLines={1}>
                          {profile.name}{age > 0 ? `, ${age}` : ""}
                        </Text>
                        {profile.city && (
                          <Text numberOfLines={1} className="text-text-secondary font-sans text-[12px] mt-0.5">
                            {profile.city}
                          </Text>
                        )}
                        {profile.recommendation_reasons?.[0] ? (
                          <View className="flex-row items-center mt-1.5">
                            <Sparkles size={11} color="#C7B8FF" />
                            <Text numberOfLines={1} className="text-[#D8CEFF] font-sans text-[11px] ml-1 flex-1">
                              {profile.recommendation_reasons[0]}
                            </Text>
                          </View>
                        ) : null}
                        {profile.shared_interests && profile.shared_interests.length > 0 ? (
                          <View className="flex-row flex-wrap gap-1 mt-2">
                            {profile.shared_interests.slice(0, 2).map((interest) => (
                              <View
                                key={interest}
                                className="bg-primary/20 border border-primary/35 px-2 py-0.5 rounded-full"
                              >
                                <Text className="text-[#E8E1FF] font-sans text-[10px] font-medium" numberOfLines={1}>
                                  {interest}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}
                      </View>
                    </Pressable>
                  </Animated.View>
                );
              })}

              {filteredProfiles.length === 0 && !discoveryLoading && (
                <View className="w-full py-20 items-center justify-center px-6">
                  <Text className="text-white font-display font-bold text-base mb-1">
                    {query ? "No matching profiles" : "No recommendations right now"}
                  </Text>
                  <Text className="text-text-secondary font-sans text-center text-[13px]">
                    {query
                      ? "Try another keyword or clear your search."
                      : "Try widening your discovery preferences or check back later."}
                  </Text>
                </View>
              )}
            </View>
          )}

          {discoveryHasMore && !query && (
            <Pressable
              onPress={() => void loadMoreDiscoveryProfiles()}
              disabled={discoveryLoading}
              className="mt-2 mb-4 self-center bg-bg-surface border border-white/15 px-6 py-3 rounded-full active:bg-bg-surface/80"
            >
              <Text className="text-white font-sans font-semibold text-[14px]">
                {discoveryLoading ? "Loading…" : "Load more recommendations"}
              </Text>
            </Pressable>
          )}
        </ScrollView>

        {showFilters && <DiscoveryFilterDialog onClose={() => setShowFilters(false)} />}
        <ProfileDetailsModal
          profile={selectedProfile}
          onClose={() => setSelectedProfile(null)}
          onLike={handleLikePress}
          onMessage={handleMessagePress}
        />
      </View>
    </SafeAreaView>
  );
}
