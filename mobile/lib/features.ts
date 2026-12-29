import { Platform } from "react-native";

// Feature flags stay false on any platform where the feature is not verified end to end
// (backend + client + real media/transport tests). Screens must not show controls for a
// disabled feature, and routes must redirect safely.
//
//   calls            WebRTC audio / video calling:
//                    - Web: enabled (uses standard browser RTCPeerConnection + Socket.IO signaling)
//                    - Native iOS/Android: disabled until custom Expo Development Builds with
//                      react-native-webrtc + physical device testing are verified (see UPG-09).
//   voiceMessages    encrypted voice note recording & playback
//   aiAssistant      privacy-preserving AI conversation/profile helpers

export function isCallingSupported(): boolean {
  if (Platform.OS !== "web") return false;
  if (typeof window === "undefined") return true; // SSR / static export shell; client verifies RTCPeerConnection
  return typeof window.RTCPeerConnection !== "undefined";
}

export const FEATURES = {
  calls: Platform.OS === "web",
  voiceMessages: true,
  aiAssistant: true,
} as const;
