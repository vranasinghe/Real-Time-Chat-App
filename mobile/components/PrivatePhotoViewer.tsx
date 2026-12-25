import React, { useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PrivateImage } from "@/components/PrivateImage";

/** Render with key={uri}, so every photo starts in the loading state. */
function ViewedPhoto({ uri, label }: { uri: string; label: string }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  return (
    <>
      <PrivateImage uri={uri} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel={label}
        onLoad={() => setState("ready")} onError={() => setState("failed")} />
      {state === "loading" && <ActivityIndicator size="large" color="#7C5CFF" accessibilityLabel="Loading photo" style={StyleSheet.absoluteFill} />}
      {state === "failed" && <Text accessibilityRole="alert" style={styles.failed}>Could not load this photo. Close it and try again.</Text>}
    </>
  );
}

/** Full-screen private photo with an action row (report or remove) underneath. */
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
  failed: { color: "#FFFFFF", fontSize: 15, lineHeight: 21, textAlign: "center", paddingHorizontal: 24, fontFamily: "Inter_400Regular" },
  footer: { paddingHorizontal: 24, paddingTop: 16, gap: 12, width: "100%", maxWidth: 480, alignSelf: "center" },
  button: { minHeight: 48, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  plain: { backgroundColor: "#382850" },
  primary: { backgroundColor: "#7C5CFF" },
  danger: { backgroundColor: "#B3204D" },
  dim: { opacity: 0.6 },
  buttonText: { color: "#FFFFFF", fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
