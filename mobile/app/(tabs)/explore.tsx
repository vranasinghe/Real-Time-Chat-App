import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, TextInput, Alert } from "react-native";
import { Image } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Search, X, Compass, SlidersHorizontal } from "lucide-react-native";
import { DiscoveryFilterDialog } from "@/components/DiscoveryFilterDialog";
import { ProfileDetailsModal, profileAge } from "@/components/ProfileDetailsModal";
import { useAppStore, Profile } from "@/lib/store";
import Animated, { FadeInDown } from "react-native-reanimated";

export default function ExploreScreen() {
  const { profiles, user, recordSwipe, isDemo } = useAppStore();
  const [searchQuery, setSearchQuery] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState<Profile | null>(null);

  const query = searchQuery.trim().toLowerCase();
  const filteredProfiles = profiles.filter(profile =>
    profile.id !== user?.id &&
    [profile.name, profile.city, ...(profile.interests ?? [])].some(value => value?.toLowerCase().includes(query))
  );

  const handleMessagePress = async (profile: Profile) => {
    setSelectedProfile(null);
    const result = await useAppStore.getState().createQuickMatch(profile);
    if (result.success) {
      router.replace("/(tabs)/chat");
    } else {
      Alert.alert(
        "Not matched yet",
        "You can chat once you've both liked each other. Try liking their profile first!"
      );
    }
  };

  const handleLikePress = async (profile: Profile) => {
    setSelectedProfile(null);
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
            Find matches by interests, name, or keywords.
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

        {!isDemo && <Pressable accessibilityRole="button" onPress={() => setShowFilters(true)}
          className="flex-row self-start items-center gap-2 rounded-full border border-white/15 px-4 py-2.5 mb-4">
          <SlidersHorizontal size={17} color="#C7B8FF" />
          <Text className="text-white font-sans font-medium">Filters</Text>
        </Pressable>}

        {/* List of profiles grid (2 columns, 4 rows max) */}
        <ScrollView showsVerticalScrollIndicator={false} className="flex-1">
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", width: "100%" }}>
            {filteredProfiles.map((profile, index) => (
              <Animated.View
                key={profile.id}
                entering={FadeInDown.delay(index * 60).springify()}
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
                      <Image source={{ uri: profile.photos[0] }} style={{ width: "100%", height: "100%", borderRadius: 0 }} contentFit="cover" contentPosition="top" />
                    ) : (
                      <View className="flex-1 items-center justify-center bg-bg-surface">
                        <Compass size={24} color="#9A8FB8" />
                      </View>
                    )}

                  </View>

                  {/* Profile mini info */}
                  <View className="p-3">
                    <Text className="text-white font-bold font-sans text-base" numberOfLines={1}>
                      {profile.name}, {profile.age ?? profileAge(profile.birthdate)}
                    </Text>
                    {profile.city && <Text numberOfLines={1} className="text-text-secondary font-sans text-[13px] mt-1">{profile.city}</Text>}
                  </View>
                </Pressable>
              </Animated.View>
            ))}

            {filteredProfiles.length === 0 && (
              <View className="w-full py-20 items-center justify-center">
                <Text className="text-text-secondary font-sans text-center">
                  {query ? "No profiles match your search." : "No profiles match your current preferences."}
                </Text>
              </View>
            )}
          </View>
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
