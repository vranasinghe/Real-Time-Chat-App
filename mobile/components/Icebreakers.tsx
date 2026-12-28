import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Sparkles } from "lucide-react-native";
import { openersVisible } from "@/lib/aiDrafts";
import { suggestOpeners, useAiEnabled } from "@/lib/aiWriting";

/**
 * Openers for a chat without messages. Picking one only fills the message box.
 * Hidden while the member writes something of their own, so a tap never replaces it. Use a `key` per match.
 */
export function Icebreakers({ matchId, text, onPick }: { matchId: string; text: string; onPick: (text: string) => void }) {
  const enabled = useAiEnabled();
  const [openers, setOpeners] = useState<string[]>([]);
  const [picked, setPicked] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  if (!enabled || !openersVisible(text, picked)) return null;

  const suggest = async () => {
    setLoading(true);
    setError("");
    try {
      const next = await suggestOpeners(matchId);
      if (mounted.current) setOpeners(next);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "We could not write suggestions right now. Please try again.");
    } finally {
      if (mounted.current) setLoading(false);
    }
  };

  return (
    <View style={styles.wrap}>
      {openers.map(opener => (
        <Pressable key={opener} onPress={() => { setPicked(opener); onPick(opener); }} accessibilityRole="button" accessibilityHint="Puts this in the message box"
          style={({ pressed }) => [styles.opener, opener === text && styles.chosen, pressed && styles.pressed]}>
          <Text style={styles.openerText}>{opener}</Text>
        </Pressable>
      ))}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <Pressable onPress={suggest} disabled={loading} accessibilityRole="button" aria-busy={loading}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
        {loading ? <ActivityIndicator size="small" color="#A996FF" /> : <Sparkles size={18} color="#A996FF" />}
        <Text style={styles.buttonText}>{openers.length ? "Suggest others" : "Suggest an opener"}</Text>
      </Pressable>
      <Text style={styles.note}>Sends both your interests to our AI provider, Anthropic. Never your messages.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingTop: 12 },
  opener: { borderWidth: 1, borderColor: "rgba(255,255,255,0.1)", backgroundColor: "#1B1035", borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 8 },
  chosen: { borderColor: "#7C5CFF" },
  pressed: { opacity: 0.7 },
  openerText: { color: "#FFFFFF", fontSize: 15, lineHeight: 22, fontFamily: "Inter_400Regular" },
  error: { color: "#FF8FB1", fontSize: 14, lineHeight: 20, marginBottom: 4, fontFamily: "Inter_400Regular" },
  button: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 44, gap: 8 },
  buttonText: { color: "#A996FF", fontSize: 15, fontFamily: "Inter_500Medium" },
  note: { color: "#9A8FB8", fontSize: 13, lineHeight: 18, marginBottom: 4, fontFamily: "Inter_400Regular" },
});
