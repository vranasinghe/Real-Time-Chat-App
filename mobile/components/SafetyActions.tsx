import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { apiJson } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { keyForReport } from "@/lib/e2ee";

const reasons = [
  ["harassment", "Harassment or threats"],
  ["scam", "Spam or scam"],
  ["impersonation", "Fake profile or impersonation"],
  ["inappropriate", "Inappropriate content"],
  ["underage", "Suspected underage user"],
  ["other", "Other"],
] as const;

type Action = "block" | "report" | "unmatch" | "mute";

type Props = {
  userId?: string;
  matchId?: string;
  messageId?: number;
  privatePhotoId?: string;
  name?: string;
  closed?: boolean;
  onSafetyNumber?: () => void;
  onClose: () => void;
  onConnectionEnded: () => void;
};

export function SafetyActions({ userId, matchId, messageId, privatePhotoId, name, closed, onSafetyNumber, onClose, onConnectionEnded }: Props) {
  const liveDemo = useAppStore(s => !!s.user?.is_demo);
  const message = useAppStore(s => messageId ? s.messages.find(m => m.id === messageId) : undefined);
  const [action, setAction] = useState<Action | null>(messageId || privatePhotoId ? "report" : null);
  const [reason, setReason] = useState<string>();
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  const submit = async () => {
    if (!action || busy || (action === "report" && !reason)) return;
    const accountId = useAppStore.getState().user?.id;
    setBusy(true);
    setError("");
    try {
      let removedMatch = matchId;
      if (action === "report") {
        const { user, matches } = useAppStore.getState();
        const partner = matches.find(m => m.id === matchId)?.other_user;
        // Opens this one message for the reviewer, and nothing else in the chat.
        const messageKey = message && user && partner ? keyForReport(message, user.id, partner) : undefined;
        await apiJson("/api/safety/reports", {
          method: "POST", body: JSON.stringify({ userId, matchId, messageId, messageKey, privatePhotoId, reason, details }), retry: true,
        });
        setSent(true);
        return;
      }
      if (action === "mute") {
        await apiJson("/api/safety/mutes", {
          method: "POST", body: JSON.stringify({ userId, kind: "mute" }), retry: true,
        });
        setSent(true);
        return;
      }
      if (action === "block") {
        const response = await apiJson<{ match_id: string | null }>("/api/safety/blocks", {
          method: "POST", body: JSON.stringify({ userId }), retry: true,
        });
        removedMatch = response.match_id ?? matchId;
      } else {
        await apiJson(`/api/matches/${encodeURIComponent(matchId!)}`, { method: "DELETE" });
      }
      const store = useAppStore.getState();
      if (store.user?.id !== accountId) return;
      store.removeConnection(removedMatch, userId);
      onConnectionEnded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const button = (label: string, press: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={[styles.button, disabled && styles.disabled]}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );

  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.heading}>
        {sent ? (action === "mute" ? "Member muted" : "Report submitted") : action === "report" ? (privatePhotoId ? "Report photo" : messageId ? "Report message" : "Report member") :
          action === "block" ? `Block ${name || "this member"}?` : action === "mute" ? `Mute or hide ${name || "this member"}?` : action === "unmatch" ? "Unmatch?" : "Safety options"}
      </Text>
      {sent ? (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {action === "mute"
            ? "This member has been muted and hidden from your discovery and status feed. You can manage muted members anytime in Privacy & Account."
            : "Dateza has received your report. The other member won’t be notified."}
        </Text>
      ) : action === "report" ? (
        <>
          {liveDemo && <Text style={styles.text}>This report is marked as demo activity. Use sample details only.</Text>}
          {message?.encrypted && <Text style={styles.text}>This message is end-to-end encrypted. Your report lets Dateza read this one message. The rest of the chat stays private.</Text>}
          {reasons.map(([value, label]) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: reason === value, disabled: busy }}
              disabled={busy} onPress={() => setReason(value)} style={[styles.button, value === reason && styles.selected]}>
              <Text style={styles.text}>{label}</Text>
            </Pressable>
          ))}
          <TextInput accessibilityLabel="Additional details, optional" placeholder="Additional details (optional)"
            placeholderTextColor="#B9AECE" value={details} onChangeText={setDetails} editable={!busy}
            multiline maxLength={1000} style={[styles.button, styles.input, styles.text]} />
        </>
      ) : action ? (
        <Text style={styles.text}>
          {action === "block"
            ? "You’ll stop seeing each other in discovery, likes, statuses, and chat. You can review or unblock members anytime in Privacy & Account."
            : action === "mute"
              ? "Hides this member from your discovery and status feeds without ending your match or notifying them."
              : "The chat will close for both of you and you won’t be matched with each other again."}
        </Text>
      ) : (
        <>
          {!closed && onSafetyNumber && button("Compare safety number", onSafetyNumber)}
          {button("Report member", () => setAction("report"))}
          {!liveDemo && !closed && userId && button("Mute / hide member", () => setAction("mute"))}
          {!liveDemo && !closed && userId && button("Block member", () => setAction("block"))}
          {!liveDemo && !closed && matchId && button("Unmatch", () => setAction("unmatch"))}
          {liveDemo && <Text style={styles.text}>Block, Mute, and Unmatch are available with a member account. Reset the demo from Demo room.</Text>}
        </>
      )}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!sent && action && button(busy ? "Submitting…" : action === "report" ? "Submit report" :
        action === "block" ? "Confirm block" : action === "mute" ? "Confirm mute" : "Confirm unmatch", submit, busy || (action === "report" && !reason))}
      <View>{button(sent ? "Done" : "Cancel", onClose, busy)}</View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 8 },
  heading: { color: "#FFFFFF", fontSize: 21, fontWeight: "700", marginBottom: 6 },
  text: { color: "#FFFFFF", fontSize: 15, lineHeight: 21 },
  button: { backgroundColor: "#382850", borderColor: "#382850", borderWidth: 1, borderRadius: 12, padding: 11 },
  input: { minHeight: 66, textAlignVertical: "top" },
  selected: { borderColor: "#C7B8FF", backgroundColor: "#503A77" },
  disabled: { opacity: 0.55 },
  error: { color: "#FF9BB9", fontSize: 14 },
});
