// UPG-06: Profile Writing & Completeness Assistant.
// Grounded strictly in user-provided profile fields — never invents facts and never auto-publishes.

import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { CheckCircle2, Circle, Sparkles } from "lucide-react-native";
import { requestProfileAssist, type ProfileAssistResponse } from "@/lib/ai";
import { applyEditableDraft, formatAiSourceBadge, type AiTone } from "@/lib/aiHelpers";

const TONES: { id: AiTone; label: string }[] = [
  { id: "warm", label: "Warm" },
  { id: "playful", label: "Playful" },
  { id: "thoughtful", label: "Thoughtful" },
  { id: "concise", label: "Concise" },
];

interface Props {
  bio: string;
  interests: string[];
  languages: string[];
  city: string;
  relationshipIntention: string | null;
  photosCount: number;
  onApplyBioDraft: (draft: string) => void;
  onToggleInterest: (interest: string) => void;
}

export function ProfileAssistantCard({
  bio,
  interests,
  languages,
  city,
  relationshipIntention,
  photosCount,
  onApplyBioDraft,
  onToggleInterest,
}: Props) {
  const [tone, setTone] = useState<AiTone>("warm");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [assist, setAssist] = useState<ProfileAssistResponse | null>(null);

  const loadSummary = useCallback(async () => {
    try {
      const res = await requestProfileAssist({
        action: "interest_suggestions",
        bio,
        interests,
        languages,
        city,
        relationship_intention: relationshipIntention,
        photos_count: photosCount,
      });
      setAssist((prev) => ({
        ...res,
        suggestions: prev?.suggestions,
      }));
    } catch {
      // Non-blocking: profile editing works fully without assistant
    }
  }, [bio, interests, languages, city, relationshipIntention, photosCount]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const runBioAction = async (action: "draft_bio" | "improve_grammar") => {
    setLoading(true);
    setError("");
    try {
      const res = await requestProfileAssist({
        action,
        bio,
        interests,
        languages,
        city,
        relationship_intention: relationshipIntention,
        photos_count: photosCount,
        tone,
      });
      setAssist(res);
    } catch (err: any) {
      setError(err?.message || "Could not generate bio suggestions right now.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Sparkles size={16} color="#C7B8FF" />
          <Text style={styles.title}>Profile Assistant</Text>
        </View>
        {assist?.completeness ? (
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreText}>{assist.completeness.score}% complete</Text>
          </View>
        ) : null}
      </View>

      <Text style={styles.sub}>
        Drafts use only what you enter — nothing is invented and nothing is saved until you tap Save Changes.
      </Text>

      {assist?.completeness?.checks ? (
        <View style={styles.checksWrap}>
          {assist.completeness.checks.map((c) => (
            <View key={c.key} style={styles.checkRow}>
              {c.done ? <CheckCircle2 size={14} color="#34D399" /> : <Circle size={14} color="#9A8FB8" />}
              <Text style={[styles.checkText, c.done && styles.checkTextDone]}>{c.label}</Text>
            </View>
          ))}
        </View>
      ) : null}

      <Text style={styles.sectionLabel}>Bio tone</Text>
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

      <View style={styles.btnRow}>
        <Pressable
          accessibilityRole="button"
          disabled={loading}
          onPress={() => void runBioAction("draft_bio")}
          style={styles.actionBtn}
        >
          <Text style={styles.actionBtnText}>Draft bio ideas</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={loading || !bio.trim()}
          onPress={() => void runBioAction("improve_grammar")}
          style={[styles.actionBtnSecondary, !bio.trim() && { opacity: 0.45 }]}
        >
          <Text style={styles.actionBtnText}>Improve grammar</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color="#7C5CFF" />
          <Text style={styles.loadingText}>Preparing drafts…</Text>
        </View>
      ) : null}

      {!!error && <Text style={styles.errorText}>{error}</Text>}

      {assist?.suggestions && assist.suggestions.length > 0 ? (
        <View style={styles.draftList}>
          {assist.suggestions.map((draft, idx) => (
            <Pressable
              key={`${idx}-${draft}`}
              accessibilityRole="button"
              onPress={() => onApplyBioDraft(applyEditableDraft(draft, 500))}
              style={({ pressed }) => [styles.draftBtn, pressed && { opacity: 0.78 }]}
            >
              <Text style={styles.draftText}>{draft}</Text>
              <Text style={styles.draftHint}>Tap to place in Bio field (editable)</Text>
            </Pressable>
          ))}
          <Text style={styles.metaText}>{formatAiSourceBadge(assist.source, assist.fallback_used)}</Text>
        </View>
      ) : null}

      {assist?.interest_suggestions && assist.interest_suggestions.length > 0 ? (
        <View style={{ marginTop: 12 }}>
          <Text style={styles.sectionLabel}>Suggested interests (tap to add)</Text>
          <View style={styles.chipRow}>
            {assist.interest_suggestions.map((interest) => (
              <Pressable
                key={interest}
                accessibilityRole="button"
                onPress={() => onToggleInterest(interest)}
                style={styles.interestChip}
              >
                <Text style={styles.interestChipText}>+ {interest}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "rgba(255,255,255,0.04)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(199,184,255,0.22)",
    padding: 14,
    marginVertical: 12,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
  scoreBadge: {
    backgroundColor: "rgba(124,92,255,0.25)",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  scoreText: { color: "#E5DDF5", fontSize: 11, fontWeight: "700" },
  sub: { color: "#9A8FB8", fontSize: 11, lineHeight: 16, marginBottom: 10 },
  checksWrap: { gap: 6, marginBottom: 12 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkText: { color: "#D6CEE8", fontSize: 12 },
  checkTextDone: { color: "#8E85A8", textDecorationLine: "line-through" },
  sectionLabel: { color: "#B9AECE", fontSize: 12, fontWeight: "600", marginBottom: 6 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  chipActive: { backgroundColor: "rgba(124,92,255,0.28)", borderColor: "#7C5CFF" },
  chipText: { color: "#B9AECE", fontSize: 11, fontWeight: "600" },
  chipTextActive: { color: "#FFFFFF" },
  btnRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  actionBtn: { flex: 1, backgroundColor: "#7C5CFF", borderRadius: 10, paddingVertical: 10, alignItems: "center" },
  actionBtnSecondary: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
  },
  actionBtnText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  loadingText: { color: "#B9AECE", fontSize: 12 },
  errorText: { color: "#FF6B9A", fontSize: 12, marginTop: 4 },
  draftList: { gap: 8, marginTop: 6 },
  draftBtn: {
    backgroundColor: "rgba(124,92,255,0.12)",
    borderWidth: 1,
    borderColor: "rgba(124,92,255,0.28)",
    borderRadius: 12,
    padding: 10,
  },
  draftText: { color: "#FFFFFF", fontSize: 13, lineHeight: 18 },
  draftHint: { color: "#C7B8FF", fontSize: 10, marginTop: 4 },
  metaText: { color: "#9A8FB8", fontSize: 10 },
  interestChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "rgba(52,211,153,0.12)",
    borderWidth: 1,
    borderColor: "rgba(52,211,153,0.3)",
  },
  interestChipText: { color: "#A7F3D0", fontSize: 11, fontWeight: "600" },
});
