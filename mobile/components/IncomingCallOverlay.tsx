import React from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import { Phone, PhoneOff, Video, ShieldCheck } from "lucide-react-native";
import { useCallStore } from "@/lib/callStore";
import { useAppStore } from "@/lib/store";

export function IncomingCallOverlay() {
  const invite = useCallStore((s) => s.incomingInvite);
  const acceptIncomingCall = useCallStore((s) => s.acceptIncomingCall);
  const declineIncomingCall = useCallStore((s) => s.declineIncomingCall);
  const matches = useAppStore((s) => s.matches);

  if (!invite) return null;

  const matched = matches.find((m) => m.id === invite.call.match_id);
  const avatar = matched?.other_user?.photos?.[0] ?? null;
  const isVideo = invite.call.call_type === "video";

  const handleAccept = async () => {
    const accepted = await acceptIncomingCall(avatar);
    if (accepted) {
      router.push(isVideo ? "/call/video" : "/call/audio");
    }
  };

  return (
    <View
      style={{
        position: "absolute",
        top: 16,
        left: 16,
        right: 16,
        zIndex: 9999,
        backgroundColor: "#1B1035",
        borderRadius: 20,
        padding: 16,
        borderWidth: 1,
        borderColor: "rgba(124, 92, 255, 0.45)",
      }}
    >
      <View className="flex-row items-center justify-between">
        <View className="flex-1 pr-3">
          <View className="flex-row items-center mb-1">
            {isVideo ? <Video size={14} color="#C7B8FF" /> : <Phone size={14} color="#C7B8FF" />}
            <Text className="text-primary font-display font-bold text-xs uppercase tracking-wider ml-1.5">
              Incoming {isVideo ? "Video" : "Audio"} Call
            </Text>
          </View>
          <Text className="text-white font-display font-bold text-lg" numberOfLines={1}>
            {invite.callerName}
          </Text>
          <View className="flex-row items-center mt-1">
            <ShieldCheck size={12} color="#9A8FB8" />
            <Text className="text-text-secondary font-sans text-[11px] ml-1">
              DTLS-SRTP media · Not recorded
            </Text>
          </View>
        </View>

        <View className="flex-row items-center gap-3">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decline incoming call"
            onPress={() => void declineIncomingCall()}
            className="w-12 h-12 rounded-full bg-like items-center justify-center active:opacity-80"
          >
            <PhoneOff size={20} color="#FFFFFF" />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Accept incoming call"
            onPress={() => void handleAccept()}
            className="w-12 h-12 rounded-full bg-emerald-500 items-center justify-center active:opacity-80"
          >
            {isVideo ? <Video size={20} color="#FFFFFF" /> : <Phone size={20} color="#FFFFFF" />}
          </Pressable>
        </View>
      </View>
    </View>
  );
}
