import React, { useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { ChevronLeft, ChevronRight, Expand, Heart, ImageOff, Lock, MessageSquare, Shield, Sparkles, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Profile } from "@/lib/types";
import { SafetyActions } from "./SafetyActions";
import { MatchPrivatePhotos } from "./MatchPrivatePhotos";
import { useAppStore } from "@/lib/store";
import { LANGUAGE_LABELS } from "@/lib/discovery";
import { INTENTION_LABELS } from "@/lib/onboardingApi";
import { ageOn, parseIsoDate, todayUtc } from "@/lib/age";
import { MAX_APP_WIDTH } from "@/lib/layout";

const palette = {
  background: "#0E0720", surface: "#1B1035", text: "#FFFFFF",
  secondary: "#B9AECE", primary: "#7C5CFF", like: "#FF2E6E", online: "#22C55E",
};

export function profileAge(birthdate?: string | null): number {
  if (!birthdate) return 0;
  const date = parseIsoDate(birthdate.slice(0, 10));
  return date ? ageOn(date, todayUtc()) : 0;
}

interface Props {
  profile: Profile | null;
  onClose: () => void;
  onLike?: (profile: Profile) => void;
  onMessage?: (profile: Profile) => void;
  /** Set only when opened from a chat with this match: shows the private photo section. */
  matchId?: string;
}

export function ProfileDetailsModal({ profile, onClose, onLike, onMessage, matchId }: Props) {
  // Unmount the gallery between profiles so photo/error state never leaks to the next person.
  return (
    <Modal visible={!!profile} transparent animationType="slide" onRequestClose={onClose}>
      {profile && <ProfileDetails key={profile.id} profile={profile} onClose={onClose} onLike={onLike} onMessage={onMessage} matchId={matchId} />}
    </Modal>
  );
}

function ProfileDetails({ profile, onClose, onLike, onMessage, matchId }: Props & { profile: Profile }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [photoIndex, setPhotoIndex] = useState(() => {
    const fullBody = profile.photos.findIndex(photo => photo.includes("profile-galleries"));
    return fullBody >= 0 ? fullBody : 0;
  });
  const [showSafety, setShowSafety] = useState(false);
  const canUseSafety = useAppStore(s => s.session && !s.isDemo && s.user?.id !== profile.id);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const photos = (profile.photos || []).filter(Boolean);
  const hasPrivatePreview = profile.id === "seed-showcase-ivy" || profile.id === "demo-showcase-ivy" ||
    (/^demo-.*-showcase-ivy$/.test(profile.id)) || (/^demo-.*-ivy$/.test(profile.id));
  const totalPhotos = photos.length + (hasPrivatePreview ? 1 : 0);
  const privatePreview = hasPrivatePreview && photoIndex === photos.length;
  const photo = photos[photoIndex];
  const generatedGalleryPhoto = photo?.includes("profile-galleries");
  const sample = (profile.id.startsWith("demo-") && (profile.id.includes("-showcase-") || profile.id.endsWith("-ivy"))) ||
    profile.id.startsWith("seed-showcase-");
  const age = profile.age ?? profileAge(profile.birthdate);
  const sheetWidth = Math.min(width, MAX_APP_WIDTH);
  const changePhoto = (index: number) => {
    setPhotoIndex(index);
    setFailed(false);
    setLoading(true);
  };
  const close = () => expanded ? setExpanded(false) : onClose();

  const photoContent = (
    <View style={[styles.photo, expanded ? { flex: 1, aspectRatio: undefined } : { height: Math.min(sheetWidth * 1.5, height * 0.5) }]}>
      {privatePreview ? (
        <View style={styles.privatePlaceholder} accessibilityLabel="Private photo locked">
          <Lock size={30} color={palette.text} />
          <Text style={styles.privateLabel}>Private photo</Text>
          <Text style={styles.privateHelp}>Available only when Ivy shares it.</Text>
        </View>
      ) : photo && !failed ? (
        <Image
          key={`${photo}-${retry}`}
          source={{ uri: photo }}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          accessibilityLabel={`${profile.name}, full photo ${photoIndex + 1} of ${photos.length}`}
          onLoadStart={() => setLoading(true)}
          onLoad={() => setLoading(false)}
          onError={() => { setFailed(true); setLoading(false); }}
        />
      ) : (
        <View style={styles.center}>
          <ImageOff size={32} color={palette.secondary} />
          <Text style={styles.muted}>{photo ? "This photo could not load." : "No photos yet."}</Text>
          {photo && <Pressable accessibilityRole="button" onPress={() => { setFailed(false); setLoading(true); setRetry(retry + 1); }} style={styles.smallButton}><Text style={styles.text}>Retry photo</Text></Pressable>}
        </View>
      )}
      {photo && loading && !failed && <View pointerEvents="none" style={styles.center}><ActivityIndicator color={palette.text} accessibilityLabel="Loading photo" /></View>}
      {photo && !expanded && <Pressable accessibilityRole="button" accessibilityLabel={`Expand ${profile.name}'s photo`} onPress={() => setExpanded(true)} style={[styles.iconButton, styles.expandButton]}><Expand size={20} color={palette.text} /></Pressable>}
      {totalPhotos > 1 && <View style={styles.photoNavigation}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous photo" disabled={photoIndex === 0} onPress={() => changePhoto(photoIndex - 1)} style={[styles.iconButton, photoIndex === 0 && styles.disabled]}><ChevronLeft color={palette.text} size={24} /></Pressable>
        <Text accessibilityLiveRegion="polite" style={styles.counter}>{photoIndex + 1} / {totalPhotos}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next photo" disabled={photoIndex === totalPhotos - 1} onPress={() => changePhoto(photoIndex + 1)} style={[styles.iconButton, photoIndex === totalPhotos - 1 && styles.disabled]}><ChevronRight color={palette.text} size={24} /></Pressable>
      </View>}
    </View>
  );

  return (
    <View style={[styles.backdrop, { paddingTop: Math.max(insets.top, 16) }]}>
      {showSafety && <View style={[styles.sheet, { width: sheetWidth, height: undefined, maxHeight: height - Math.max(insets.top, 16), paddingBottom: insets.bottom }]}>
        <SafetyActions userId={profile.id} name={profile.name} onClose={() => setShowSafety(false)} onConnectionEnded={onClose} />
      </View>}
      {!showSafety && <>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Dismiss profile" accessibilityRole="button" />
      <View accessibilityViewIsModal style={[styles.sheet, { width: sheetWidth, maxHeight: height - Math.max(insets.top, 16) }, expanded && styles.expanded]}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.headerTitle}>{expanded ? `${profile.name}'s photo` : "Full Profile"}</Text>
          {canUseSafety && !expanded && <Pressable accessibilityRole="button" accessibilityLabel="Safety options"
            onPress={() => setShowSafety(true)} style={styles.iconButton}><Shield size={21} color={palette.text} /></Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "Back to profile details" : "Close profile"} onPress={close} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}><X size={22} color={palette.text} /></Pressable>
        </View>
        {expanded ? photoContent : <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
          {photoContent}
          <View style={styles.body}>
            <View style={styles.identity}>
              <Text accessibilityRole="header" style={styles.name}>{profile.name}{age > 0 ? `, ${age}` : ""}</Text>
              {profile.is_online && <Text style={styles.online}>Online now</Text>}
            </View>
            {(sample || generatedGalleryPhoto) && <Text style={styles.sample}>{sample ? "Fictional demo profile · AI-generated photo" : "AI-generated additional photo"}</Text>}
            {matchId && <MatchPrivatePhotos matchId={matchId} userId={profile.id} name={profile.name} onLeave={onClose} />}
            {(typeof profile.compatibility_score === "number" || (profile.recommendation_reasons && profile.recommendation_reasons.length > 0)) && (
              <View style={styles.whyBox}>
                <View style={styles.whyHeader}>
                  <Sparkles size={16} color="#C7B8FF" />
                  <Text accessibilityRole="header" style={styles.whyTitle}>Why Recommended</Text>
                  {typeof profile.compatibility_score === "number" && (
                    <View style={styles.whyBadge}>
                      <Text style={styles.whyBadgeText}>{profile.compatibility_score}% Alignment</Text>
                    </View>
                  )}
                </View>
                {profile.recommendation_reasons?.map((reason) => (
                  <Text key={reason} style={styles.whyReason}>• {reason}</Text>
                ))}
                <Text style={styles.whyFootnote}>
                  Based on shared interests and mutual preference alignment.
                </Text>
              </View>
            )}
            <Text accessibilityRole="header" style={styles.heading}>About Me</Text>
            <Text style={styles.bio}>{profile.bio || "This person hasn't added a bio yet."}</Text>
            <Text accessibilityRole="header" style={styles.heading}>Personal Details</Text>
            {[
              ["Age", age > 0 ? `${age} years` : "Not shared"],
              ["City", profile.city || "Not shared"],
              ["Languages", profile.languages?.map(language => LANGUAGE_LABELS[language] ?? language).join(", ") || "Not shared"],
              ["Relationship intention", profile.relationship_intention ? INTENTION_LABELS[profile.relationship_intention] ?? profile.relationship_intention : "Not shared"],
              ["Height", profile.height_cm ? `${profile.height_cm} cm` : "Not shared"],
              ["Gender", profile.gender ? profile.gender.charAt(0).toUpperCase() + profile.gender.slice(1) : "Not shared"],
              ["Interested in", profile.looking_for === "male" ? "Men" : profile.looking_for === "female" ? "Women" : profile.looking_for === "everyone" ? "Everyone" : profile.looking_for || "Not shared"],
            ].map(([label, value]) => <View key={label} style={styles.detailRow}><Text style={styles.muted}>{label}</Text><Text style={styles.detailValue}>{value}</Text></View>)}
            <Text accessibilityRole="header" style={styles.heading}>Interests</Text>
            <View style={styles.interests}>{profile.interests?.length ? profile.interests.map(interest => {
              const isShared = profile.shared_interests?.some(s => s.toLowerCase() === interest.toLowerCase());
              return (
                <View key={interest} style={[styles.interest, isShared && styles.sharedInterest]}>
                  <Text style={[styles.interestText, isShared && styles.sharedInterestText]}>
                    {isShared ? `★ ${interest}` : interest}
                  </Text>
                </View>
              );
            }) : <Text style={styles.muted}>No interests shared yet.</Text>}</View>
          </View>
        </ScrollView>}
        {!expanded && (onLike || onMessage) && <View style={[styles.actions, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          {onLike && <Pressable accessibilityRole="button" onPress={() => onLike(profile)} style={({ pressed }) => [styles.action, { backgroundColor: palette.like }, pressed && styles.pressed]}><Heart size={20} color={palette.text} /><Text style={styles.actionText}>Like</Text></Pressable>}
          {onMessage && <Pressable accessibilityRole="button" onPress={() => onMessage(profile)} style={({ pressed }) => [styles.action, { backgroundColor: palette.primary }, pressed && styles.pressed]}><MessageSquare size={20} color={palette.text} /><Text style={styles.actionText}>Message</Text></Pressable>}
        </View>}
      </View>
      </>}
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "flex-end", alignItems: "center" },
  sheet: { height: "94%", backgroundColor: palette.background, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: "hidden" },
  expanded: { height: "100%", backgroundColor: "#07030F" },
  header: { paddingLeft: 24, paddingRight: 12, minHeight: 64, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  headerTitle: { flex: 1, color: palette.text, fontSize: 18, fontFamily: "SpaceGrotesk_600SemiBold" },
  iconButton: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 24, backgroundColor: "rgba(14,7,32,0.88)" },
  photo: { width: "100%", backgroundColor: "#07030F" },
  privatePlaceholder: { ...StyleSheet.absoluteFillObject, backgroundColor: "#554257", alignItems: "center", justifyContent: "center", gap: 10 },
  privateLabel: { color: palette.text, fontSize: 19, fontFamily: "Inter_600SemiBold" },
  privateHelp: { color: "#E2D7E5", fontSize: 14, fontFamily: "Inter_400Regular" },
  center: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 16 },
  expandButton: { position: "absolute", right: 16, top: 16 },
  photoNavigation: { position: "absolute", bottom: 12, left: 16, right: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  counter: { backgroundColor: "rgba(14,7,32,0.88)", color: palette.text, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 16, fontFamily: "Inter_600SemiBold" },
  disabled: { opacity: 0.35 }, pressed: { opacity: 0.75 },
  body: { paddingHorizontal: 24, paddingTop: 24 },
  identity: { gap: 8 }, name: { color: palette.text, fontSize: 30, fontFamily: "SpaceGrotesk_700Bold" },
  online: { color: palette.online, fontSize: 13, fontFamily: "Inter_600SemiBold" },
  sample: { color: palette.secondary, fontSize: 12, lineHeight: 18, marginTop: 12, fontFamily: "Inter_400Regular" },
  heading: { color: palette.text, fontSize: 19, marginTop: 28, marginBottom: 12, fontFamily: "SpaceGrotesk_600SemiBold" },
  bio: { color: palette.secondary, fontSize: 16, lineHeight: 25, fontFamily: "Inter_400Regular" },
  muted: { color: palette.secondary, fontSize: 15, lineHeight: 23, fontFamily: "Inter_400Regular" },
  text: { color: palette.text, fontFamily: "Inter_600SemiBold" }, smallButton: { padding: 16, borderRadius: 12, backgroundColor: palette.primary },
  detailRow: { flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.08)" },
  detailValue: { flexShrink: 1, textAlign: "right", color: palette.text, fontSize: 15, lineHeight: 23, fontFamily: "Inter_500Medium" },
  interests: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  interest: { backgroundColor: palette.surface, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20 },
  interestText: { color: "#D2C6FF", fontSize: 14, fontFamily: "Inter_500Medium" },
  sharedInterest: { backgroundColor: "rgba(124,92,255,0.28)", borderWidth: 1, borderColor: "rgba(124,92,255,0.65)" },
  sharedInterestText: { color: "#FFFFFF", fontFamily: "Inter_600SemiBold" },
  whyBox: { marginTop: 20, padding: 16, borderRadius: 18, backgroundColor: "rgba(124,92,255,0.12)", borderWidth: 1, borderColor: "rgba(124,92,255,0.28)", gap: 6 },
  whyHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  whyTitle: { flex: 1, color: palette.text, fontSize: 16, fontFamily: "SpaceGrotesk_600SemiBold" },
  whyBadge: { backgroundColor: "rgba(124,92,255,0.3)", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  whyBadgeText: { color: "#FFFFFF", fontSize: 12, fontFamily: "Inter_600SemiBold" },
  whyReason: { color: "#EAE4FF", fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular" },
  whyFootnote: { color: palette.secondary, fontSize: 11, marginTop: 4, fontFamily: "Inter_400Regular" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 12, paddingHorizontal: 24, paddingTop: 16, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)" },
  action: { flex: 1, minWidth: 120, minHeight: 52, paddingHorizontal: 12, paddingVertical: 14, borderRadius: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  actionText: { color: palette.text, fontSize: 16, fontFamily: "Inter_600SemiBold" },
});
