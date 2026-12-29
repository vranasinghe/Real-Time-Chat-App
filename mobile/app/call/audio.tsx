import React, { useEffect, useRef } from "react";
import { View, Text, Pressable, Image, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, Redirect } from "expo-router";
import { Mic, MicOff, Volume2, VolumeX, PhoneOff, ShieldCheck } from "lucide-react-native";
import { isCallingSupported } from "@/lib/features";
import { useCallStore } from "@/lib/callStore";
import { formatCallDuration } from "@/lib/webrtc";

function WebRemoteAudio({ stream, muted }: { stream: MediaStream | null; muted: boolean }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.muted = muted;
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream, muted]);

  if (Platform.OS !== "web") return null;
  return React.createElement("audio", {
    ref,
    autoPlay: true,
    playsInline: true,
    style: { display: "none" },
  });
}

function statusLabel(uiStatus: string, durationSeconds: number): string {
  switch (uiStatus) {
    case "calling":
      return "Starting call…";
    case "ringing":
      return "Ringing…";
    case "connecting":
      return "Connecting encrypted media…";
    case "connected":
      return formatCallDuration(durationSeconds);
    case "reconnecting":
      return "Reconnecting…";
    case "ended":
      return "Call ended";
    case "error":
      return "Call unavailable";
    default:
      return "Ready";
  }
}

function AudioCallScreenImpl() {
  const activeCall = useCallStore((s) => s.activeCall);
  const peerName = useCallStore((s) => s.peerName);
  const peerAvatar = useCallStore((s) => s.peerAvatar);
  const uiStatus = useCallStore((s) => s.uiStatus);
  const muted = useCallStore((s) => s.muted);
  const speakerOn = useCallStore((s) => s.speakerOn);
  const remoteStream = useCallStore((s) => s.remoteStream);
  const durationSeconds = useCallStore((s) => s.durationSeconds);
  const relayOnlyActive = useCallStore((s) => s.relayOnlyActive);
  const error = useCallStore((s) => s.error);
  const warning = useCallStore((s) => s.warning);
  const hangUp = useCallStore((s) => s.hangUp);
  const toggleMute = useCallStore((s) => s.toggleMute);
  const toggleSpeaker = useCallStore((s) => s.toggleSpeaker);

  const handleClose = async () => {
    if (activeCall) {
      await hangUp();
    }
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/chat");
  };

  if (!activeCall && uiStatus === "idle") {
    return <Redirect href="/(tabs)/chat" />;
  }

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <WebRemoteAudio stream={remoteStream} muted={!speakerOn} />
      <View className="flex-1 justify-between items-center px-6 py-10">
        <View className="items-center mt-8">
          <Text className="text-primary font-sans font-semibold text-[13px] uppercase tracking-widest mb-1.5">
            Voice Call
          </Text>
          <Text className="text-white text-3xl font-bold font-display tracking-tight">
            {peerName || "Match"}
          </Text>
          <Text className="text-text-secondary font-sans text-base mt-2">
            {statusLabel(uiStatus, durationSeconds)}
          </Text>
          <View className="flex-row items-center mt-3 px-3 py-1 rounded-full bg-bg-surface/70 border border-white/10">
            <ShieldCheck size={13} color="#C7B8FF" />
            <Text className="text-text-secondary font-sans text-[11px] ml-1.5">
              DTLS-SRTP media{relayOnlyActive ? " · TURN Relay" : ""} · Not recorded
            </Text>
          </View>
        </View>

        <View className="w-44 h-44 rounded-full border-2 border-primary/30 items-center justify-center p-2.5 bg-primary/10">
          <View className="w-full h-full rounded-full overflow-hidden items-center justify-center bg-bg-surface">
            {peerAvatar ? (
              <Image source={{ uri: peerAvatar }} className="w-full h-full" resizeMode="cover" />
            ) : (
              <Text className="text-white font-display font-bold text-4xl">
                {(peerName || "M").slice(0, 1).toUpperCase()}
              </Text>
            )}
          </View>
        </View>

        <View className="w-full items-center">
          {warning ? (
            <View className="bg-amber-500/15 border border-amber-400/30 rounded-xl px-4 py-2.5 mb-4 w-full">
              <Text className="text-amber-200 font-sans text-xs text-center">{warning}</Text>
            </View>
          ) : null}
          {error ? (
            <View accessibilityRole="alert" accessibilityLiveRegion="polite" className="bg-like/15 border border-like/30 rounded-xl px-4 py-2.5 mb-4 w-full">
              <Text className="text-like font-sans text-xs text-center">{error}</Text>
            </View>
          ) : null}

          <View className="w-full flex-row justify-center items-center gap-6 pb-4">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
              onPress={toggleMute}
              disabled={!activeCall}
              className={`w-14 h-14 rounded-full border items-center justify-center ${
                muted ? "bg-primary/30 border-primary" : "bg-bg-surface border-white/10"
              }`}
            >
              {muted ? <MicOff size={20} color="#FFFFFF" /> : <Mic size={20} color="#FFFFFF" />}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={activeCall ? "End call" : "Close call screen"}
              onPress={() => void handleClose()}
              className="w-20 h-20 rounded-full bg-like items-center justify-center active:scale-95"
            >
              <PhoneOff size={26} color="#FFFFFF" />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={speakerOn ? "Mute remote audio" : "Enable remote audio"}
              onPress={toggleSpeaker}
              disabled={!activeCall}
              className={`w-14 h-14 rounded-full border items-center justify-center ${
                !speakerOn ? "bg-primary/30 border-primary" : "bg-bg-surface border-white/10"
              }`}
            >
              {speakerOn ? <Volume2 size={20} color="#FFFFFF" /> : <VolumeX size={20} color="#FFFFFF" />}
            </Pressable>
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}

export default function AudioCallScreen() {
  if (!isCallingSupported()) return <Redirect href="/(tabs)/chat" />;
  return <AudioCallScreenImpl />;
}
