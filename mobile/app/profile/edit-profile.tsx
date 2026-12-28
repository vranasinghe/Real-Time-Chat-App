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
import { BioCoach } from "@/components/BioCoach";
import { pickProfileImage } from "@/lib/imagePicker";
import { GENDER_LABELS, INTERESTED_IN_LABELS } from "@/lib/onboardingApi";
import { ChoiceChips, ProfileDiscoveryFields, type ProfileDiscovery } from "@/components/ProfileDiscoveryFields";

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
  const [loading, setLoading] = useState(false);

  const handleChangePhoto = async () => {
    if (photoBusy) return;
    setPhotoBusy(true);
    try {
      const asset = await pickProfileImage();
      if (!asset) return;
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
          <BioCoach bio={bio} onPick={setBio} />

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
