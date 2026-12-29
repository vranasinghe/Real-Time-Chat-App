// UPG-06: Optional conversation starters using shared interests & public profile only.
// Never uses private chat history and never sends a message automatically — tapping fills the editable draft.

import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { RefreshCw, Sparkles, X } from "lucide-react-native";
import { fetchConversationStarters, type ConversationStartersResponse } from "@/lib/ai";
import { applyEditableDraft, formatAiSourceBadge, type AiLanguage, type AiTone } from "@/lib/aiHelpers";

const TONES: { id: AiTone; label: string }[] = [
  { id: "warm", label: "Warm" },
  { id: "playful", label: "Playful" },
  { id: "thoughtful", label: "Thoughtful" },
  { id: "concise", label: "Concise" },
];

const LANGS: { id: AiLanguage; label: string }[] = [
  { id: "en", label: "English" },
  { id: "si", label: "Sinhala (Exp.)" },
  { id: "ta", label: "Tamil (Exp.)" },
];

interface Props {
  matchId: string;
  partnerName?: string;
  onPickDraft: (draft: string) => void;
  onDismiss?: () => void;
}

export function ConversationStarters({ matchId, partnerName, onPickDraft, onDismiss }: Props) {
  const [tone, setTone] = useState<AiTone>("warm");
  const [language, setLanguage] = useState<AiLanguage>("en");
  const [seed, setSeed] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ConversationStartersResponse | null>(null);

  const load = useCallback(
    async (nextTone: AiTone, nextLang: AiLanguage, nextSeed: number) => {
      setLoading(true);
      setError("");
      try {
        const res = await fetchConversationStarters({
          matchId,
          tone: nextTone,
          language: nextLang,
          seed: nextSeed,
        });
        setResult(res);
      } catch (err: any) {
        setError(err?.message || "Could not load conversation starters.");
      } finally {
        setLoading(false);
      }
    },
    [matchId]
  );

  useEffect(() => {
    void load(tone, language, seed);
  }, [load, tone, language, seed]);

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Sparkles size={15} color="#C7B8FF" />
          <Text style={styles.title}>
            Conversation starters{partnerName ? ` for ${partnerName}` : ""}
          </Text>
        </View>
        <View style={styles.headerActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Regenerate conversation starters"
            disabled={loading}
            onPress={() => setSeed((s) => s + 1)}
            style={styles.iconBtn}
          >
            <RefreshCw size={14} color="#C7B8FF" />
          </Pressable>
          {onDismiss ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close conversation starters"
              onPress={onDismiss}
              style={styles.iconBtn}
            >
              <X size={15} color="#9A8FB8" />
            </Pressable>
          ) : null}
        </View>
      </View>

      <Text style={styles.sub}>
        Based only on shared interests and public profile info — never private chat history. Tap to edit before sending.
      </Text>

      <View style={styles.chipRow}>
        {TONES.map((t) => (
          <Pressable
            key={t.id}
            accessibilityRole="button"
            onPress={() => setTone(t.id)}
            style={[styles.chip, tone === t.id && styles.chipActive]}
          >
            <Text style={[styles.chipText, tone === t.id && styles.chipTextActive]}>{t.label}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.chipRow}>
        {LANGS.map((l) => (
          <Pressable
            key={l.id}
            accessibilityRole="button"
            onPress={() => setLanguage(l.id)}
            style={[styles.chip, language === l.id && styles.chipActive]}
          >
            <Text style={[styles.chipText, language === l.id && styles.chipTextActive]}>{l.label}</Text>
          </Pressable>
        ))}
      </View>

      {loading ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color="#7C5CFF" />
          <Text style={styles.loadingText}>Preparing ideas…</Text>
        </View>
      ) : error ? (
        <Text style={styles.errorText}>{error}</Text>
      ) : result ? (
        <View style={styles.list}>
          {result.suggestions.map((item, idx) => (
            <Pressable
              key={`${idx}-${item}`}
              accessibilityRole="button"
              accessibilityLabel={`Use starter draft: ${item}`}
              onPress={() => onPickDraft(applyEditableDraft(item))}
              style={({ pressed }) => [styles.suggestionBtn, pressed && { opacity: 0.78 }]}
            >
              <Text style={styles.suggestionText}>{item}</Text>
            </Pressable>
          ))}
          <Text style={styles.badge}>
            {formatAiSourceBadge(result.source, result.fallback_used)}
            {result.shared_interests_used.length > 0
              ? ` · Shared: ${result.shared_interests_used.slice(0, 3).join(", ")}`
              : ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "rgba(255,255,255,0.05)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(199,184,255,0.22)",
    padding: 14,
    marginHorizontal: 14,
    marginBottom: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1 },
  title: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBtn: {
    padding: 6,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  sub: { color: "#9A8FB8", fontSize: 11, lineHeight: 16, marginBottom: 10 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  chipActive: {
    backgroundColor: "rgba(124,92,255,0.25)",
    borderColor: "#7C5CFF",
  },
  chipText: { color: "#B9AECE", fontSize: 11, fontWeight: "600" },
  chipTextActive: { color: "#FFFFFF" },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 },
  loadingText: { color: "#B9AECE", fontSize: 12 },
  errorText: { color: "#FF6B9A", fontSize: 12, paddingVertical: 6 },
  list: { gap: 8, marginTop: 2 },
  suggestionBtn: {
    backgroundColor: "rgba(124,92,255,0.12)",
    borderWidth: 1,
    borderColor: "rgba(124,92,255,0.28)",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  suggestionText: { color: "#FFFFFF", fontSize: 13, lineHeight: 18 },
  badge: { color: "#9A8FB8", fontSize: 10, marginTop: 2 },
});
