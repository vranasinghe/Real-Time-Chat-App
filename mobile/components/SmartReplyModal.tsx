// UPG-06: Smart Replies & Draft Rewriting Modal.
// Enforces explicit consent before sending selected message text, never stores content,
// and inserts output strictly into the editable draft composer (never auto-sends).

import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Sparkles, X } from "lucide-react-native";
import { requestSmartReplies, type SmartRepliesResponse } from "@/lib/ai";
import { applyEditableDraft, formatAiSourceBadge, type SmartReplyMode } from "@/lib/aiHelpers";

const MODES: { id: SmartReplyMode; label: string }[] = [
  { id: "suggested_replies", label: "Suggested replies" },
  { id: "grammar", label: "Grammar" },
  { id: "friendly", label: "Friendly" },
  { id: "formal", label: "Formal" },
  { id: "concise", label: "Concise" },
];

interface Props {
  visible: boolean;
  sourceText: string;
  initialMode: SmartReplyMode;
  onUseDraft: (draft: string) => void;
  onClose: () => void;
}

export function SmartReplyModal({ visible, sourceText, initialMode, onUseDraft, onClose }: Props) {
  const [mode, setMode] = useState<SmartReplyMode>(initialMode);
  const [consentGiven, setConsentGiven] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SmartRepliesResponse | null>(null);

  useEffect(() => {
    if (visible) {
      setMode(initialMode);
      setConsentGiven(false);
      setError("");
      setResult(null);
    }
  }, [visible, initialMode, sourceText]);

  const runAssist = async (selectedMode: SmartReplyMode) => {
    if (!sourceText.trim()) {
      setError("Select a message or type a draft first.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await requestSmartReplies({
        text: sourceText.trim(),
        mode: selectedMode,
        consentConfirmed: true,
      });
      setConsentGiven(true);
      setResult(res);
    } catch (err: any) {
      setError(err?.message || "Could not generate writing suggestions right now.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <Sparkles size={17} color="#C7B8FF" />
              <Text style={styles.title}>Writing Assistant</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10}>
              <X size={18} color="#9A8FB8" />
            </Pressable>
          </View>

          <View style={styles.quoteBox}>
            <Text style={styles.quoteLabel}>Selected text</Text>
            <Text style={styles.quoteText} numberOfLines={3}>
              {sourceText}
            </Text>
          </View>

          <View style={styles.modeRow}>
            {MODES.map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                onPress={() => {
                  setMode(m.id);
                  if (consentGiven) void runAssist(m.id);
                }}
                style={[styles.chip, mode === m.id && styles.chipActive]}
              >
                <Text style={[styles.chipText, mode === m.id && styles.chipTextActive]}>{m.label}</Text>
              </Pressable>
            ))}
          </View>

          {!consentGiven && !loading ? (
            <View style={styles.consentBox}>
              <Text style={styles.consentTitle}>Privacy notice & consent</Text>
              <Text style={styles.consentBody}>
                Only this single selected text is sent for temporary writing assistance. Your chat history is never uploaded, nothing is stored on the server, and drafts are never sent automatically.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void runAssist(mode)}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Allow & Generate Drafts</Text>
              </Pressable>
            </View>
          ) : loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color="#7C5CFF" />
              <Text style={styles.loadingText}>Generating editable drafts…</Text>
            </View>
          ) : error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={() => void runAssist(mode)} style={styles.retryBtn}>
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            </View>
          ) : result ? (
            <ScrollView style={styles.resultsScroll} contentContainerStyle={{ gap: 8 }}>
              {result.suggestions.map((s, idx) => (
                <Pressable
                  key={`${idx}-${s}`}
                  accessibilityRole="button"
                  onPress={() => {
                    onUseDraft(applyEditableDraft(s));
                    onClose();
                  }}
                  style={({ pressed }) => [styles.suggestionBtn, pressed && { opacity: 0.78 }]}
                >
                  <Text style={styles.suggestionText}>{s}</Text>
                  <Text style={styles.useHint}>Tap to edit in message box</Text>
                </Pressable>
              ))}
              <Text style={styles.metaText}>
                {formatAiSourceBadge(result.source, result.fallback_used)}
                {result.external_processing_used ? " · External provider" : " · On-server rule baseline"} · Never stored
              </Text>
            </ScrollView>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(8,6,18,0.75)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#17112B",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    padding: 18,
    maxHeight: "82%",
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
  quoteBox: {
    backgroundColor: "rgba(255,255,255,0.05)",
    borderRadius: 12,
    padding: 10,
    marginBottom: 12,
  },
  quoteLabel: { color: "#9A8FB8", fontSize: 10, fontWeight: "700", marginBottom: 4, textTransform: "uppercase" },
  quoteText: { color: "#E5DDF5", fontSize: 13, lineHeight: 18 },
  modeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 14 },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  chipActive: { backgroundColor: "rgba(124,92,255,0.28)", borderColor: "#7C5CFF" },
  chipText: { color: "#B9AECE", fontSize: 12, fontWeight: "600" },
  chipTextActive: { color: "#FFFFFF" },
  consentBox: {
    backgroundColor: "rgba(124,92,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(124,92,255,0.25)",
    borderRadius: 14,
    padding: 14,
  },
  consentTitle: { color: "#FFFFFF", fontSize: 13, fontWeight: "700", marginBottom: 6 },
  consentBody: { color: "#B9AECE", fontSize: 12, lineHeight: 18, marginBottom: 12 },
  primaryBtn: { backgroundColor: "#7C5CFF", borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  primaryBtnText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
  loadingBox: { alignItems: "center", paddingVertical: 20, gap: 8 },
  loadingText: { color: "#B9AECE", fontSize: 12 },
  errorBox: { paddingVertical: 10, gap: 10 },
  errorText: { color: "#FF6B9A", fontSize: 13 },
  retryBtn: { alignSelf: "flex-start", backgroundColor: "rgba(255,255,255,0.08)", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  retryText: { color: "#FFFFFF", fontSize: 12, fontWeight: "600" },
  resultsScroll: { maxHeight: 280 },
  suggestionBtn: {
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(199,184,255,0.25)",
    borderRadius: 12,
    padding: 12,
  },
  suggestionText: { color: "#FFFFFF", fontSize: 14, lineHeight: 19 },
  useHint: { color: "#C7B8FF", fontSize: 11, marginTop: 6 },
  metaText: { color: "#9A8FB8", fontSize: 11, marginTop: 4 },
});
