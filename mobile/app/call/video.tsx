import React, { useEffect, useRef } from "react";
import { View, Text, Pressable, StyleSheet, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, Redirect } from "expo-router";
import {
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  PhoneOff,
  Camera,
  CameraOff,
  RefreshCw,
  ShieldCheck,
} from "lucide-react-native";
import { isCallingSupported } from "@/lib/features";
import { useCallStore } from "@/lib/callStore";
import { canOfferCameraSwitch, formatCallDuration } from "@/lib/webrtc";

function WebVideoElement({
  stream,
  muted,
  mirror,
  fill,
}: {
  stream: MediaStream | null;
  muted: boolean;
  mirror?: boolean;
  fill?: boolean;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.muted = muted;
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream, muted]);

  if (Platform.OS !== "web" || !stream) return null;
  return React.createElement("video", {
    ref,
    autoPlay: true,
    playsInline: true,
    muted,
    style: {
      width: "100%",
      height: "100%",
      objectFit: "cover",
      transform: mirror ? "scaleX(-1)" : undefined,
      position: fill ? "absolute" : "relative",
      inset: fill ? 0 : undefined,
    },
  });
}

function statusLabel(uiStatus: string, durationSeconds: number): string {
  switch (uiStatus) {
    case "calling":
      return "Starting video call…";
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

function VideoCallScreenImpl() {
  const activeCall = useCallStore((s) => s.activeCall);
  const peerName = useCallStore((s) => s.peerName);
  const uiStatus = useCallStore((s) => s.uiStatus);
  const muted = useCallStore((s) => s.muted);
  const cameraOff = useCallStore((s) => s.cameraOff);
  const speakerOn = useCallStore((s) => s.speakerOn);
  const cameraCount = useCallStore((s) => s.cameraCount);
  const relayOnlyActive = useCallStore((s) => s.relayOnlyActive);
  const localStream = useCallStore((s) => s.localStream);
  const remoteStream = useCallStore((s) => s.remoteStream);
  const durationSeconds = useCallStore((s) => s.durationSeconds);
  const error = useCallStore((s) => s.error);
  const warning = useCallStore((s) => s.warning);
  const hangUp = useCallStore((s) => s.hangUp);
  const toggleMute = useCallStore((s) => s.toggleMute);
  const toggleCamera = useCallStore((s) => s.toggleCamera);
  const switchCamera = useCallStore((s) => s.switchCamera);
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

  const hasRemoteVideo = Boolean(remoteStream && remoteStream.getVideoTracks().length > 0);

  return (
    <View style={styles.container}>
      {hasRemoteVideo ? (
        <WebVideoElement stream={remoteStream} muted={!speakerOn} fill />
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.placeholderCenter]}>
          <View className="w-28 h-28 rounded-full bg-bg-surface border border-white/10 items-center justify-center mb-4">
            <Text className="text-white font-display font-bold text-4xl">
              {(peerName || "M").slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <Text className="text-text-secondary font-sans text-sm">
            {uiStatus === "connected" ? "Remote camera is off" : statusLabel(uiStatus, durationSeconds)}
          </Text>
        </View>
      )}

      {/* Header Overlay */}
      <SafeAreaView className="w-full px-6 py-4 absolute top-0 left-0 right-0 bg-black/35">
        <View className="flex-row justify-between items-center">
          <View>
            <Text className="text-white text-2xl font-bold font-display">{peerName || "Match"}</Text>
            <Text className="text-white/80 font-sans text-sm mt-0.5">
              {statusLabel(uiStatus, durationSeconds)}
            </Text>
          </View>
          <View className="flex-row items-center px-3 py-1 rounded-full bg-black/40 border border-white/15">
            <ShieldCheck size={12} color="#C7B8FF" />
            <Text className="text-white/80 font-sans text-[11px] ml-1">
              DTLS-SRTP{relayOnlyActive ? " · Relay" : ""}
            </Text>
          </View>
        </View>
      </SafeAreaView>

      {/* Local PiP Self View */}
      {localStream && !cameraOff ? (
        <View className="absolute bottom-36 right-6 w-28 aspect-[3/4] rounded-2xl border border-white/20 overflow-hidden bg-bg-surface">
          <WebVideoElement stream={localStream} muted mirror />
        </View>
      ) : null}

      {/* Status / Warning / Error Banner */}
      {(warning || error) ? (
        <View accessibilityRole="alert" accessibilityLiveRegion="polite" className="absolute bottom-36 left-6 right-40 bg-black/70 border border-white/15 rounded-xl px-3.5 py-2.5">
          <Text className={error ? "text-like font-sans text-xs" : "text-amber-200 font-sans text-xs"}>
            {error || warning}
          </Text>
        </View>
      ) : null}

      {/* Bottom Controls */}
      <View className="absolute bottom-8 left-6 right-6 flex-row justify-center items-center gap-4 bg-black/50 px-5 py-4 rounded-[32px] border border-white/10">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cameraOff ? "Turn camera on" : "Turn camera off"}
          onPress={toggleCamera}
          disabled={!activeCall}
          className={`w-12 h-12 rounded-full items-center justify-center ${
            cameraOff ? "bg-primary/40" : "bg-white/15"
          }`}
        >
          {cameraOff ? <CameraOff size={18} color="#FFFFFF" /> : <Camera size={18} color="#FFFFFF" />}
        </Pressable>

        {canOfferCameraSwitch(cameraCount) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Switch camera"
            onPress={() => void switchCamera()}
            disabled={!activeCall || cameraOff}
            className="w-12 h-12 rounded-full bg-white/15 items-center justify-center"
          >
            <RefreshCw size={18} color="#FFFFFF" />
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
          onPress={toggleMute}
          disabled={!activeCall}
          className={`w-12 h-12 rounded-full items-center justify-center ${
            muted ? "bg-primary/40" : "bg-white/15"
          }`}
        >
          {muted ? <MicOff size={18} color="#FFFFFF" /> : <Mic size={18} color="#FFFFFF" />}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={speakerOn ? "Mute remote audio" : "Unmute remote audio"}
          onPress={toggleSpeaker}
          disabled={!activeCall}
          className={`w-12 h-12 rounded-full items-center justify-center ${
            !speakerOn ? "bg-primary/40" : "bg-white/15"
          }`}
        >
          {speakerOn ? <Volume2 size={18} color="#FFFFFF" /> : <VolumeX size={18} color="#FFFFFF" />}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={activeCall ? "End video call" : "Close call screen"}
          onPress={() => void handleClose()}
          className="w-14 h-14 rounded-2xl bg-like items-center justify-center active:scale-95"
        >
          <PhoneOff size={22} color="#FFFFFF" />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0E0720",
  },
  placeholderCenter: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0E0720",
  },
});

export default function VideoCallScreen() {
  if (!isCallingSupported()) return <Redirect href="/(tabs)/chat" />;
  return <VideoCallScreenImpl />;
}
