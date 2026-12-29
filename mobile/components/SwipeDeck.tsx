import React from "react";
import { useReadNote } from "@/lib/e2ee/hooks";
import {
  ActivityIndicator,
  View,
  Text,
  StyleSheet,
  useWindowDimensions,
  Pressable,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  runOnJS,
  interpolate,
} from "react-native-reanimated";
import { X, Heart, MessageSquare, Sparkles } from "lucide-react-native";
import { Profile } from "@/lib/store";
import { Image } from "expo-image";
import { profileAge } from "@/components/ProfileDetailsModal";
import { MAX_APP_WIDTH } from "@/lib/layout";

interface SwipeDeckProps {
  profiles: Profile[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onSwipe: (profile: Profile, direction: "like" | "pass" | "super") => void;
  onMessagePress: (profile: Profile) => void;
  onViewProfile: (profile: Profile) => void;
  onReset?: () => void;
  onFilters?: () => void;
}

export function SwipeDeck({ profiles, loading, error, onRetry, onSwipe, onMessagePress, onViewProfile, onReset, onFilters }: SwipeDeckProps) {
  const window = useWindowDimensions();
  const readNote = useReadNote();
  const SW = Math.min(window.width, MAX_APP_WIDTH);
  const CARD_W = SW - 32;
  const CARD_H = Math.max(180, Math.min(CARD_W * 1.28, window.height - 438));
  const SWIPE_THRESHOLD = SW * 0.38;
  const activeProfiles = profiles.slice(0, 3);

  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);

  const pan = Gesture.Pan()
    .minDistance(12)
    .onStart(() => {
      startX.value = tx.value;
      startY.value = ty.value;
    })
    .onUpdate((e) => {
      tx.value = startX.value + e.translationX;
      ty.value = startY.value + e.translationY;
    })
    .onEnd((e) => {
      const vx = e.velocityX;
      const dx = tx.value;

      if (dx > SWIPE_THRESHOLD || vx > 900) {
        tx.value = withSpring(SW * 1.6, { velocity: vx }, () => {
          runOnJS(onSwipe)(profiles[0], "like");
        });
      } else if (dx < -SWIPE_THRESHOLD || vx < -900) {
        tx.value = withSpring(-SW * 1.6, { velocity: vx }, () => {
          runOnJS(onSwipe)(profiles[0], "pass");
        });
      } else {
        tx.value = withSpring(0, { damping: 15 });
        ty.value = withSpring(0, { damping: 15 });
      }
    });

  const topProfileId = profiles[0]?.id;
  React.useEffect(() => {
    tx.value = withSpring(0);
    ty.value = withSpring(0);
  }, [topProfileId, tx, ty]);

  const triggerRight = () => {
    if (!profiles.length) return;
    tx.value = withTiming(SW * 1.6, { duration: 320 }, () => {
      runOnJS(onSwipe)(profiles[0], "like");
    });
  };

  const triggerLeft = () => {
    if (!profiles.length) return;
    tx.value = withTiming(-SW * 1.6, { duration: 320 }, () => {
      runOnJS(onSwipe)(profiles[0], "pass");
    });
  };

  const topCardAnim = useAnimatedStyle(() => {
    const rotate = interpolate(tx.value, [-SW / 2, 0, SW / 2], [-12, 0, 12]);
    return {
      transform: [
        { translateX: tx.value },
        { translateY: ty.value },
        { rotate: `${rotate}deg` },
      ],
    };
  });

  const likeStampAnim = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [0, SW * 0.22], [0, 1], "clamp"),
  }));

  const nopeStampAnim = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [-SW * 0.22, 0], [1, 0], "clamp"),
  }));

  /* ── Loading / Error / Empty states ── */
  if (profiles.length === 0 && loading) {
    return (
      <View style={styles.empty}>
        <ActivityIndicator size="large" color="#7C5CFF" />
        <Text style={[styles.emptyTitle, { marginTop: 18 }]}>Finding recommendations…</Text>
        <Text style={styles.emptyBody}>Matching your preferences and shared interests.</Text>
      </View>
    );
  }

  if (profiles.length === 0 && error) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>Could not load profiles</Text>
        <Text style={styles.emptyBody}>{error}</Text>
        {onRetry && (
          <Pressable accessibilityRole="button" onPress={onRetry} style={styles.resetBtn}>
            <Text style={styles.resetBtnTxt}>Try again</Text>
          </Pressable>
        )}
      </View>
    );
  }

  if (profiles.length === 0) {
    return (
      <View style={styles.empty}>
        <View style={styles.emptyIconWrap}>
          <Heart size={32} color="#9A8FB8" />
        </View>
        <Text style={styles.emptyTitle}>No profiles to show</Text>
        <Text style={styles.emptyBody}>
          {onFilters ? "Try widening your filters or check back later." : "Check back later or start over."}
        </Text>
        {onFilters && <Pressable accessibilityRole="button" onPress={onFilters} style={styles.resetBtn}>
          <Text style={styles.resetBtnTxt}>Adjust filters</Text>
        </Pressable>}
        {onReset && (
          <Pressable onPress={onReset} style={styles.resetBtn}>
            <Text style={styles.resetBtnTxt}>🔄  Start Over</Text>
          </Pressable>
        )}
      </View>
    );
  }

  /* ── Main deck ── */
  return (
    <View style={styles.root}>

      {/* Card stack */}
      <View style={styles.deckArea}>
        {activeProfiles.map((profile, index) => {
          const note = readNote(profile);
          const isTop = index === 0;
          const age = profile.age ?? profileAge(profile.birthdate);

          /* Background cards */
          if (!isTop) {
            const scale = 1 - index * 0.04;
            const vert = -(index * 10); // stack slightly upward
            return (
              <View
                key={profile.id}
                style={[
                  styles.card,
                  { width: CARD_W, height: CARD_H },
                  {
                    zIndex: 20 - index,
                    transform: [{ scale }, { translateY: vert }],
                    opacity: 1 - index * 0.12,
                  },
                ]}
              >
                {profile.photos[0] ? (
                  <Image
                    source={{ uri: profile.photos[0] }}
                    style={styles.cardPhoto}
                    contentPosition="top"
                    contentFit="cover"
                  />
                ) : (
                  <View style={styles.noPhoto}>
                    <View style={styles.noPhotoIcon}>
                      <Text style={styles.noPhotoIconText}>🖼</Text>
                    </View>
                    <Text style={styles.noPhotoText}>No Image Preview</Text>
                  </View>
                )}
              </View>
            );
          }

          /* Top (interactive) card */
          return (
            <GestureDetector key={profile.id} gesture={pan}>
              <Animated.View style={[styles.card, { zIndex: 30, width: CARD_W, height: CARD_H }, topCardAnim]}>

                {/* Photo or placeholder */}
                <Pressable
                  style={StyleSheet.absoluteFill}
                  accessibilityRole="button"
                  accessibilityLabel={`View ${profile.name}'s full profile`}
                  onPress={() => onViewProfile(profile)}
                >
                {profile.photos[0] ? (
                  <Image
                    source={{ uri: profile.photos[0] }}
                    style={styles.cardPhoto}
                    contentPosition="top"
                    contentFit="cover"
                  />
                ) : (
                  <View style={styles.noPhoto}>
                    <View style={styles.noPhotoIcon}>
                      <Text style={styles.noPhotoIconText}>🖼</Text>
                    </View>
                    <Text style={styles.noPhotoText}>No Image Preview</Text>
                  </View>
                )}
                </Pressable>

                {/* LIKE stamp */}
                <Animated.View style={[styles.likeStamp, likeStampAnim]}>
                  <Text style={styles.likeStampTxt}>LIKE</Text>
                </Animated.View>

                {/* NOPE stamp */}
                <Animated.View style={[styles.nopeStamp, nopeStampAnim]}>
                  <Text style={styles.nopeStampTxt}>NOPE</Text>
                </Animated.View>

                {/* Top-left badges */}
                <View style={styles.badgesRow}>
                  {typeof (profile.compatibility_score ?? profile.match_percent) === "number" && (
                    <View style={styles.badge}>
                      <Text style={styles.badgeTxt}>
                        {profile.compatibility_score ?? profile.match_percent}% Match
                      </Text>
                    </View>
                  )}
                </View>

                {/* Bottom info overlay */}
                <View style={styles.infoOverlay}>
                  {profile.swipe_message && (note || profile.swipe_message_encrypted) && (
                    <View style={styles.swipeNoteBubble}>
                      <Text style={styles.swipeNoteLabel}>Intro Note 💌</Text>
                      <Text style={styles.swipeNoteText} numberOfLines={2}>
                        {note ? `"${note}"` : "This note can’t be opened on this device."}
                      </Text>
                    </View>
                  )}

                  {/* Online Now chip (truthful: only shown when actually online) */}
                  {profile.is_online && (
                    <View style={styles.onlineChip}>
                      <View style={styles.onlineDot} />
                      <Text style={styles.onlineTxt}>Online Now</Text>
                    </View>
                  )}

                  <Text style={styles.profileName}>
                    {profile.name}{age > 0 ? ` - ${age}` : ""}
                  </Text>

                  {profile.recommendation_reasons && profile.recommendation_reasons.length > 0 && (
                    <View style={styles.reasonRow}>
                      <Sparkles size={12} color="#C7B8FF" />
                      <Text style={styles.reasonTxt} numberOfLines={1}>
                        {profile.recommendation_reasons[0]}
                      </Text>
                    </View>
                  )}

                  {profile.shared_interests && profile.shared_interests.length > 0 && (
                    <View style={styles.sharedRow}>
                      {profile.shared_interests.slice(0, 3).map((item) => (
                        <View key={item} style={styles.sharedChip}>
                          <Text style={styles.sharedChipTxt}>{item}</Text>
                        </View>
                      ))}
                    </View>
                  )}

                  <Text style={styles.profileBio} numberOfLines={2}>
                    {profile.bio}
                  </Text>

                  <Pressable
                    onPress={() => onViewProfile(profile)}
                    accessibilityRole="button"
                    accessibilityLabel={`View ${profile.name}'s full profile details`}
                    style={styles.viewProfileBtn}
                  >
                    <Text style={styles.viewProfileTxt}>View Full Profile</Text>
                  </Pressable>
                </View>

              </Animated.View>
            </GestureDetector>
          );
        })}
      </View>

      {/* Action buttons row */}
      <View style={styles.actionRow}>
        {/* Pass */}
        <Pressable onPress={triggerLeft} style={styles.passBtn}>
          <X size={24} color="#9A8FB8" strokeWidth={2.5} />
        </Pressable>

        {/* Like FAB */}
        <Pressable onPress={triggerRight} style={styles.likeBtn}>
          <Heart size={30} color="#FFFFFF" fill="#FFFFFF" />
        </Pressable>

        {/* Message */}
        <Pressable
          onPress={() => onMessagePress(profiles[0])}
          style={styles.msgBtn}
        >
          <MessageSquare size={22} color="#7C5CFF" strokeWidth={2} />
        </Pressable>
      </View>

    </View>
  );
}

/* ───────────── Styles ───────────── */
const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
  },

  /* ── Deck ── */
  deckArea: {
    flex: 1,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  card: {
    position: "absolute",
    borderRadius: 26,
    overflow: "hidden",
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.07)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.45,
    shadowRadius: 22,
    elevation: 14,
  },
  cardPhoto: {
    width: "100%",
    height: "100%",
  },

  /* ── No-photo placeholder ── */
  noPhoto: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#2A2044",
  },
  noPhotoIcon: {
    width: 72,
    height: 72,
    borderRadius: 18,
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  noPhotoIconText: { fontSize: 28 },
  noPhotoText: {
    color: "#9A8FB8",
    fontSize: 13,
    fontFamily: "Inter_400Regular",
  },

  /* ── Stamps ── */
  likeStamp: {
    position: "absolute",
    top: 44,
    left: 22,
    borderWidth: 3.5,
    borderColor: "#22C55E",
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 5,
    transform: [{ rotate: "-12deg" }],
  },
  likeStampTxt: {
    color: "#22C55E",
    fontSize: 26,
    fontFamily: "Inter_700Bold",
    letterSpacing: 3,
  },
  nopeStamp: {
    position: "absolute",
    top: 44,
    right: 22,
    borderWidth: 3.5,
    borderColor: "#FF2E6E",
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 5,
    transform: [{ rotate: "12deg" }],
  },
  nopeStampTxt: {
    color: "#FF2E6E",
    fontSize: 26,
    fontFamily: "Inter_700Bold",
    letterSpacing: 3,
  },

  /* ── Badges ── */
  badgesRow: {
    position: "absolute",
    top: 18,
    left: 18,
    flexDirection: "row",
    gap: 8,
  },
  badge: {
    backgroundColor: "rgba(14,7,32,0.70)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.15)",
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeTxt: {
    color: "#FFFFFF",
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
  },

  /* ── Three-dot ── */
  moreBtn: {
    position: "absolute",
    top: 16,
    right: 16,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "rgba(0,0,0,0.30)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.07)",
    alignItems: "center",
    justifyContent: "center",
  },

  /* ── Info overlay ── */
  infoOverlay: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    paddingBottom: 20,
    paddingTop: 52,
    backgroundColor: "rgba(10,5,28,0.68)",
  },
  onlineChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(34,197,94,0.18)",
    borderWidth: 1,
    borderColor: "rgba(34,197,94,0.35)",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignSelf: "flex-start",
    marginBottom: 8,
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#22C55E",
    marginRight: 5,
  },
  onlineTxt: {
    color: "#22C55E",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  profileName: {
    color: "#FFFFFF",
    fontSize: 26,
    fontFamily: "SpaceGrotesk_700Bold",
    fontStyle: "italic",
    marginBottom: 5,
    lineHeight: 30,
  },
  profileBio: {
    color: "rgba(255,255,255,0.65)",
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    lineHeight: 17,
    marginBottom: 12,
  },
  reasonRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
  },
  reasonTxt: {
    color: "#D8CEFF",
    fontSize: 12,
    fontFamily: "Inter_500Medium",
    flexShrink: 1,
  },
  sharedRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 8,
  },
  sharedChip: {
    backgroundColor: "rgba(124,92,255,0.24)",
    borderWidth: 1,
    borderColor: "rgba(124,92,255,0.45)",
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  sharedChipTxt: {
    color: "#E8E1FF",
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
  },
  viewProfileBtn: {
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    alignSelf: "flex-start",
  },
  viewProfileTxt: {
    color: "#FFFFFF",
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
  },

  /* ── Action row ── */
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    paddingVertical: 10,
    width: "100%",
  },
  passBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "rgba(27,16,53,0.95)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  likeBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#FF2E6E",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#FF2E6E",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.55,
    shadowRadius: 16,
    elevation: 12,
  },
  msgBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: "rgba(27,16,53,0.95)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },

  /* ── Empty state ── */
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 40,
  },
  emptyIconWrap: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.06)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  emptyTitle: {
    color: "#FFFFFF",
    fontSize: 22,
    fontFamily: "SpaceGrotesk_700Bold",
    textAlign: "center",
    marginBottom: 10,
  },
  emptyBody: {
    color: "#9A8FB8",
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 20,
    marginBottom: 28,
  },
  resetBtn: {
    backgroundColor: "#7C5CFF",
    paddingHorizontal: 28,
    paddingVertical: 13,
    borderRadius: 999,
    shadowColor: "#7C5CFF",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 14,
    elevation: 8,
  },
  resetBtnTxt: {
    color: "#FFFFFF",
    fontSize: 15,
    fontFamily: "Inter_700Bold",
    letterSpacing: 0.3,
  },
  swipeNoteBubble: {
    backgroundColor: "rgba(124, 92, 255, 0.15)",
    borderWidth: 1,
    borderColor: "rgba(124, 92, 255, 0.3)",
    borderRadius: 14,
    padding: 10,
    marginBottom: 10,
  },
  swipeNoteLabel: {
    color: "#7C5CFF",
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    textTransform: "uppercase",
    marginBottom: 2,
  },
  swipeNoteText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    fontStyle: "italic",
    lineHeight: 16,
  },
});
