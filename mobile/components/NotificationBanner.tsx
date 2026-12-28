import React, { useEffect } from "react";
import { View, Text, Pressable, Image, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { Heart, MessageSquare, UserCheck, X } from "lucide-react-native";
import { bannerFor } from "@/lib/notificationState";
import { useNotificationStore } from "@/lib/notificationStore";
import { useAppStore } from "@/lib/store";

const AUTO_DISMISS_MS = 4500;

export function NotificationBanner() {
  const insets = useSafeAreaInsets();
  const dismissBanner = useNotificationStore((s) => s.dismissBanner);
  const markRead = useNotificationStore((s) => s.markRead);
  const userId = useAppStore((s) => s.user?.id);
  const activeBanner = useNotificationStore((s) => bannerFor(s.activeBanner, userId));

  useEffect(() => {
    if (!activeBanner) return;
    const timer = setTimeout(() => {
      dismissBanner();
    }, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [activeBanner, dismissBanner]);

  if (!activeBanner) return null;

  const handleOpen = () => {
    const banner = activeBanner;
    dismissBanner();
    if (banner.notificationId) {
      markRead(userId, [banner.notificationId]);
    }
    if ((banner.type === "message" || banner.type === "match") && banner.matchId) {
      router.push({ pathname: "/chat-thread", params: { matchId: banner.matchId } });
    } else if (banner.type === "like") {
      router.push("/(tabs)/likes");
    } else {
      router.push("/notifications");
    }
  };

  const renderBadgeIcon = () => {
    if (activeBanner.type === "like") return <Heart size={11} color="#FF2E6E" fill="#FF2E6E" />;
    if (activeBanner.type === "match") return <UserCheck size={11} color="#7C5CFF" />;
    return <MessageSquare size={11} color="#7C5CFF" />;
  };

  return (
    <View pointerEvents="box-none" style={[styles.container, { top: Math.max(insets.top + 8, 14) }]}>
      <Animated.View entering={FadeInUp.duration(220)} exiting={FadeOutUp.duration(180)} style={styles.cardWrap}>
        <Pressable onPress={handleOpen} style={styles.card} accessibilityRole="button" accessibilityLabel={`${activeBanner.title}: ${activeBanner.body}`}>
          <View style={styles.avatarWrap}>
            {activeBanner.avatar ? (
              <Image source={{ uri: activeBanner.avatar }} style={styles.avatar} />
            ) : (
              <View style={styles.avatarFallback}>
                <Text style={styles.avatarLetter}>{activeBanner.title.slice(0, 1).toUpperCase()}</Text>
              </View>
            )}
            <View style={styles.typeBadge}>{renderBadgeIcon()}</View>
          </View>

          <View style={styles.textWrap}>
            <Text numberOfLines={1} style={styles.title}>
              {activeBanner.title}
            </Text>
            <Text numberOfLines={2} style={styles.body}>
              {activeBanner.body}
            </Text>
          </View>

          <Pressable
            onPress={(e) => {
              e.stopPropagation();
              dismissBanner();
            }}
            hitSlop={10}
            style={styles.closeBtn}
            accessibilityLabel="Dismiss notification"
          >
            <X size={16} color="#9A8FB8" />
          </Pressable>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    left: 14,
    right: 14,
    zIndex: 9999,
    alignItems: "center",
  },
  cardWrap: {
    width: "100%",
    maxWidth: 420,
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(27, 16, 53, 0.97)",
    borderWidth: 1,
    borderColor: "rgba(124, 92, 255, 0.45)",
    borderRadius: 20,
    paddingVertical: 12,
    paddingHorizontal: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.45,
    shadowRadius: 18,
    elevation: 18,
  },
  avatarWrap: {
    position: "relative",
    marginRight: 12,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
  },
  avatarFallback: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "rgba(124,92,255,0.22)",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarLetter: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
  typeBadge: {
    position: "absolute",
    bottom: -2,
    right: -2,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  textWrap: {
    flex: 1,
    paddingRight: 8,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 2,
  },
  body: {
    color: "#C5BCDD",
    fontSize: 13,
    lineHeight: 17,
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.06)",
  },
});
