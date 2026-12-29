import React, { useState } from "react";
import { View, Text, Pressable, ScrollView, Image, Alert } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { ArrowLeft, Camera, User } from "lucide-react-native";
import { useAppStore } from "@/lib/store";
import { PrivatePhotoAlbum } from "@/components/PrivatePhotoAlbum";
import { usePrivatePhotosEnabled } from "@/lib/privatePhotos";
import { PrimaryButton } from "@/components/PrimaryButton";
import { TextField } from "@/components/TextField";
import { pickProfileImage } from "@/lib/imagePicker";
import { GENDER_LABELS, INTERESTED_IN_LABELS } from "@/lib/onboardingApi";
import { ChoiceChips, ProfileDiscoveryFields, type ProfileDiscovery } from "@/components/ProfileDiscoveryFields";
import { ProfileAssistantCard } from "@/components/ProfileAssistantCard";
import { FEATURES } from "@/lib/features";
import { checkPhotoQuality } from "@/lib/ai";
import { summarizePhotoQuality } from "@/lib/aiHelpers";

export default function EditProfileScreen() {
  const { user, completeSetup, uploadPhoto } = useAppStore();
  const privatePhotos = usePrivatePhotosEnabled();
  const [photoBusy, setPhotoBusy] = useState(false);
  const [name, setName] = useState(user?.name || "");
  const [bio, setBio] = useState(user?.bio || "");
  const [details, setDetails] = useState<ProfileDiscovery>({
    city: user?.city ?? "", languages: user?.languages ?? [], relationship_intention: user?.relationship_intention ?? null,
  });
  const email = user?.email || ""; // shown for reference; changing the sign-in email is not supported yet
  const [gender, setGender] = useState(user?.gender ?? "");
  const [lookingFor, setLookingFor] = useState(user?.looking_for ?? "");
  const [interests, setInterests] = useState<string[]>(user?.interests ?? []);
  const [photoFeedback, setPhotoFeedback] = useState<{ blocking: boolean; headline: string; messages: string[] } | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleInterest = (label: string) => {
    setInterests((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label].slice(0, 12)
    );
  };

  const handleChangePhoto = async () => {
    if (photoBusy) return;
    setPhotoBusy(true);
    setPhotoFeedback(null);
    try {
      const asset = await pickProfileImage();
      if (!asset) return;
      if (FEATURES.aiAssistant && asset.base64) {
        try {
          const quality = await checkPhotoQuality(asset.base64);
          const summary = summarizePhotoQuality(quality);
          setPhotoFeedback(summary);
          if (summary.blocking) {
            Alert.alert(summary.headline, summary.messages.join("\n"));
            return;
          }
        } catch {
          // Quality check failure never blocks normal photo upload
        }
      }
      const url = await uploadPhoto({ uri: asset.uri, base64: asset.base64 });
      // The new photo becomes the main one; the rest keep their order
      await completeSetup({ photos: [url, ...(user?.photos ?? []).filter((p) => p !== url)] });
    } catch (e: any) {
      Alert.alert("Could not change photo", e?.message || "Please try again.");
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      Alert.alert("Error", "Name cannot be empty");
      return;
    }

    setLoading(true);
    try {
      await completeSetup({
        name,
        bio,
        interests,
        ...(gender ? { gender } : {}),
        ...(lookingFor ? { looking_for: lookingFor } : {}),
        ...details,
      });
      setLoading(false);
      Alert.alert("Success", "Profile updated successfully!", [
        { text: "OK", onPress: () => router.back() }
      ]);
    } catch (error) {
      setLoading(false);
      Alert.alert("Could not update profile", error instanceof Error ? error.message : "Please try again.");
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <ScrollView contentContainerStyle={{ flexGrow: 1 }} className="px-6 py-6" showsVerticalScrollIndicator={false}>
        
        {/* Navigation & Header */}
        <View className="w-full flex-row items-center mb-6">
          <Pressable
            onPress={() => {
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace("/(tabs)/profile");
              }
            }}
            hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
            className="py-2 pr-4 active:opacity-60"
          >
            <ArrowLeft size={24} color="#FFFFFF" />
          </Pressable>
          <Text className="text-white text-2xl font-bold font-display">
            Edit Profile
          </Text>
        </View>

        {/* Editable Avatar */}
        <View className="items-center mb-8 relative">
          <View className="w-24 h-24 rounded-full border border-white/10 overflow-hidden items-center justify-center bg-bg-surface">
            {user?.photos && user.photos.length > 0 ? (
              <Image source={{ uri: user.photos[0] }} className="w-full h-full object-cover" />
            ) : (
              <User size={36} color="#9A8FB8" />
            )}
          </View>
          <Pressable
            onPress={handleChangePhoto}
            disabled={photoBusy}
            accessibilityRole="button"
            accessibilityLabel="Change profile photo"
            className="absolute bottom-0 w-8 h-8 rounded-full bg-primary border border-bg-base items-center justify-center active:scale-95"
          >
            <Camera size={14} color="#FFFFFF" />
          </Pressable>
        </View>

        {photoFeedback ? (
          <View
            className="mb-4 rounded-xl px-4 py-3 border"
            style={{
              backgroundColor: photoFeedback.blocking ? "rgba(255,46,110,0.12)" : "rgba(124,92,255,0.12)",
              borderColor: photoFeedback.blocking ? "rgba(255,46,110,0.35)" : "rgba(199,184,255,0.3)",
            }}
          >
            <Text className="text-white text-xs font-bold mb-1">{photoFeedback.headline}</Text>
            {photoFeedback.messages.map((msg, i) => (
              <Text key={i} className="text-xs" style={{ color: "#D6CEE8" }}>
                • {msg}
              </Text>
            ))}
          </View>
        ) : null}

        {/* Fields */}
        <View className="flex-1 space-y-4">
          <TextField
            label="Full Name"
            placeholder="Enter your name"
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
          />

          <TextField
            label="Bio"
            placeholder="Write a short bio about yourself"
            value={bio}
            onChangeText={setBio}
            multiline
            numberOfLines={4}
            style={{ height: 100, textAlignVertical: "top" }}
          />

          {interests.length > 0 ? (
            <View className="mt-2 mb-1">
              <Text className="text-xs font-semibold mb-2" style={{ color: "#B9AECE" }}>
                Selected Interests (tap to remove)
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {interests.map((item) => (
                  <Pressable
                    key={item}
                    onPress={() => toggleInterest(item)}
                    className="px-3 py-1.5 rounded-full"
                    style={{
                      backgroundColor: "rgba(124,92,255,0.25)",
                      borderWidth: 1,
                      borderColor: "#7C5CFF",
                    }}
                  >
                    <Text className="text-white text-xs font-semibold">{item} ×</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {FEATURES.aiAssistant ? (
            <ProfileAssistantCard
              bio={bio}
              interests={interests}
              languages={details.languages ?? []}
              city={details.city ?? ""}
              relationshipIntention={details.relationship_intention ?? null}
              photosCount={user?.photos?.length ?? 0}
              onApplyBioDraft={(draft) => setBio(draft)}
              onToggleInterest={toggleInterest}
            />
          ) : null}

          <TextField
            label="Email Address (cannot be changed here)"
            value={email}
            editable={false}
            keyboardType="email-address"
            autoCapitalize="none"
          />

          <ProfileDiscoveryFields value={details} onChange={setDetails} />

          <ChoiceChips label="My gender" labels={GENDER_LABELS} values={[gender]} onSelect={setGender} />
          <ChoiceChips label="I’d like to meet" labels={INTERESTED_IN_LABELS} values={[lookingFor]} onSelect={setLookingFor} />

          {privatePhotos && <PrivatePhotoAlbum />}
        </View>

        {/* Save button sticky at bottom */}
        <View className="mt-8 mb-4">
          <PrimaryButton
            label="Save Changes"
            onPress={handleSave}
            loading={loading}
          />
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}
