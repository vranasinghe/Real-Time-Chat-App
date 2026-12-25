import React from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PrivateImage } from "@/components/PrivateImage";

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
          {uri && <PrivateImage uri={uri} style={StyleSheet.absoluteFill} contentFit="contain" accessibilityLabel={label} />}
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
  photo: { flex: 1 },
  footer: { paddingHorizontal: 24, paddingTop: 16, gap: 12, width: "100%", maxWidth: 480, alignSelf: "center" },
  button: { minHeight: 48, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center" },
  plain: { backgroundColor: "#382850" },
  primary: { backgroundColor: "#7C5CFF" },
  danger: { backgroundColor: "#B3204D" },
  dim: { opacity: 0.6 },
  buttonText: { color: "#FFFFFF", fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
