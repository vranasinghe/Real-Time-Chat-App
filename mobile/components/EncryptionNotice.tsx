import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useAppStore } from "@/lib/store";
import { useEncryption } from "@/lib/e2ee";
import type { ChatBlock } from "@/lib/e2ee/hooks";
import type { Profile } from "@/lib/types";

const openSecurity = () => router.push("/profile/message-security");
const tryAgain = () => {
  const { userId, isDemo, start } = useEncryption.getState();
  if (userId) void start(userId, isDemo);
};

type Action = { label: string; onPress: () => void };

function Notice({ text, actions = [] }: { text: string; actions?: Action[] }) {
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <Text style={styles.text}>{text}</Text>
      {actions.length > 0 && (
        <View style={styles.actions}>
          {actions.map(({ label, onPress }, index) => (
            <Pressable key={label} accessibilityRole="button" onPress={onPress} style={[styles.button, index === 0 && styles.primary]}>
              <Text style={styles.buttonText}>{label}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

/** Above the chat list: what the member must do so their messages stay readable. */
export function EncryptionReminder() {
  const status = useEncryption(s => s.status);
  const codeSaved = useEncryption(s => s.codeSaved);
  const isLiveDemo = useAppStore(s => !!s.user?.is_demo);
  if (status === "needs-code") {
    return <Notice text="Your messages are locked on this device. Enter your recovery code to read them." actions={[{ label: "Enter code", onPress: openSecurity }]} />;
  }
  if (status === "error") {
    return <Notice text="We could not set up message encryption. Check your connection." actions={[{ label: "Try again", onPress: tryAgain }]} />;
  }
  if (status === "ready" && !codeSaved && !isLiveDemo) {
    return <Notice text="Save your recovery code. Without it, you lose your messages if you lose this device." actions={[{ label: "See my code", onPress: openSecurity }]} />;
  }
  return null;
}

/** In place of the message box while a message could not be encrypted. */
export function ChatBlockNotice({ block, partner, onCompare }: { block: ChatBlock; partner: Profile; onCompare: () => void }) {
  if (block === "loading") return <Notice text="Setting up encryption…" />;
  if (block === "error") {
    return <Notice text="We could not set up message encryption. Check your connection." actions={[{ label: "Try again", onPress: tryAgain }]} />;
  }
  if (block === "needs-code") {
    return <Notice text="Enter your recovery code to read and send messages on this device." actions={[{ label: "Enter code", onPress: openSecurity }]} />;
  }
  if (block === "no-key") {
    return <Notice text={partner.id.startsWith("demo-")
      ? `You can write as soon as ${partner.name} joins the demo.`
      : `${partner.name} needs to open the latest version of Dateza before you can send encrypted messages.`} />;
  }
  return (
    <Notice
      text={`${partner.name}’s encryption key changed. This happens with a new device or a lost recovery code, but it could also be someone pretending to be ${partner.name}.`}
      actions={[{ label: "Compare safety number", onPress: onCompare }, { label: "Accept and continue", onPress: () => useEncryption.getState().accept(partner) }]}
    />
  );
}

const styles = StyleSheet.create({
  notice: { backgroundColor: "#1B1035", borderWidth: 1, borderColor: "#503A77", borderRadius: 16, padding: 16, marginBottom: 16, gap: 12 },
  text: { color: "#FFFFFF", fontSize: 14, lineHeight: 21, fontFamily: "Inter_400Regular" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, borderRadius: 12, backgroundColor: "#382850" },
  primary: { backgroundColor: "#7C5CFF" },
  buttonText: { color: "#FFFFFF", fontSize: 14, fontFamily: "Inter_600SemiBold" },
});
