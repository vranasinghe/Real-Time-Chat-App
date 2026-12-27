import React, { useEffect, useState } from "react";
import { ActivityIndicator, AppState, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Eye, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BlurredPrivateImage, PrivateImage } from "@/components/PrivateImage";

/**
 * Blurred until it is held, and blurred again on release. Render with key={uri}, so every photo starts loading and hidden.
 * Both versions are loaded up front: changing the blur of one image would download it again on Android and iOS.
 */
function ViewedPhoto({ uri, label }: { uri: string; label: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [revealed, setRevealed] = useState(false);
  const ready = state === "ready";
  const visible = ready && revealed;

  // Leaving the app can swallow the release, so hide the photo then too.
  useEffect(() => {
    const sub = AppState.addEventListener("change", next => { if (next !== "active") setRevealed(false); });
    return () => sub.remove();
  }, []);

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${visible ? "shown" : "blurred"}`}
        accessibilityHint="Hold to view" disabled={!ready}
        onPressIn={() => setRevealed(true)} onPressOut={() => setRevealed(false)}
        // A screen reader cannot hold, so its activate gesture shows or hides the photo instead.
        accessibilityActions={[{ name: "activate", label: visible ? "Hide photo" : "Show photo" }]}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === "activate") setRevealed(shown => !shown); }}
        style={StyleSheet.absoluteFill}>
        {/* Touches go to the button, so holding does not open the browser's image menu or start a drag. */}
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <BlurredPrivateImage size="full" uri={uri} style={[StyleSheet.absoluteFill, visible && styles.hidden]} contentFit="contain"
            onError={() => setState("failed")} />
          <PrivateImage uri={uri} style={[StyleSheet.absoluteFill, !visible && styles.hidden]} contentFit="contain"
            onLoad={() => setState(now => now === "failed" ? now : "ready")} onError={() => setState("failed")} />
          {ready && !visible && (
            <View style={styles.hintArea}>
              <View style={styles.hint}>
                <Eye color="#FFFFFF" size={20} />
                <Text style={styles.buttonText}>Hold to view</Text>
              </View>
            </View>
          )}
        </View>
      </Pressable>
      {state === "loading" && <ActivityIndicator size="large" color="#7C5CFF" accessibilityLabel="Loading photo" style={StyleSheet.absoluteFill} />}
      {state === "failed" && <Text accessibilityRole="alert" style={styles.failed}>Could not load this photo. Close it and try again.</Text>}
    </>
  );
}

/** Full-screen private photo, visible only while held, with an action row (report or remove) underneath. */
export function PrivatePhotoViewer({ uri, label, onClose, children }: {
  uri: string | null; label: string; onClose: () => void; children?: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={uri !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View accessibilityViewIsModal style={[styles.screen, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close photo" onPress={onClose} style={styles.close}>
          <X color="#FFFFFF" size={24} />
        </Pressable>
        <View style={styles.photo}>
          {uri && <ViewedPhoto key={uri} uri={uri} label={label} />}
        </View>
        <View style={styles.footer}>{children}</View>
      </View>
    </Modal>
  );
}

export function PhotoButton({ label, onPress, disabled, tone = "plain" }: {
  label: string; onPress: () => void; disabled?: boolean; tone?: "plain" | "primary" | "danger";
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, styles[tone], (pressed || disabled) && styles.dim]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#07030F" },
  close: { alignSelf: "flex-end", padding: 16 },
  photo: { flex: 1, justifyContent: "center" },
  hidden: { opacity: 0 },
  hintArea: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  hint: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 24, backgroundColor: "rgba(7,3,15,0.72)" },
  failed: { color: "#FFFFFF", fontSize: 15, lineHeight: 21, textAlign: "center", paddingHorizontal: 24, fontFamily: "Inter_400Regular" },
  footer: { paddingHorizontal: 24, paddingTop: 16, gap: 12, width: "100%", maxWidth: 480, alignSelf: "center" },
  button: { minHeight: 48, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  plain: { backgroundColor: "#382850" },
  primary: { backgroundColor: "#7C5CFF" },
  danger: { backgroundColor: "#B3204D" },
  dim: { opacity: 0.6 },
  buttonText: { color: "#FFFFFF", fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
