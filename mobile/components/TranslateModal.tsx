// UPG-06: User-initiated message translation modal.
// Flow: Decrypted locally -> User chooses Translate & target language -> Explicit consent ->
// Result displayed locally alongside the preserved original message (never replaces original).

import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Languages, X } from "lucide-react-native";
import { requestMessageTranslation } from "@/lib/ai";
import type { AiLanguage, LocalTranslationEntry } from "@/lib/aiHelpers";

const TARGETS: { id: AiLanguage; label: string }[] = [
  { id: "en", label: "English" },
  { id: "si", label: "Sinhala (සිංහල)" },
  { id: "ta", label: "Tamil (தமிழ்)" },
];

interface Props {
  visible: boolean;
  messageId: string;
  originalText: string;
  onTranslated: (entry: LocalTranslationEntry) => void;
  onClose: () => void;
}

export function TranslateModal({ visible, messageId, originalText, onTranslated, onClose }: Props) {
  const [target, setTarget] = useState<AiLanguage>("en");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (visible) {
      setError("");
      setLoading(false);
    }
  }, [visible, messageId]);

  const handleTranslate = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await requestMessageTranslation({
        text: originalText,
        targetLanguage: target,
        consentConfirmed: true,
      });
      onTranslated({
        messageId,
        originalText: res.original_text,
        translatedText: res.translated_text,
        targetLanguage: res.target_language,
        source: res.source,
        partial: res.partial,
        notice: res.notice,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || "Translation is unavailable right now. The original message is unchanged.");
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
              <Languages size={17} color="#C7B8FF" />
              <Text style={styles.title}>Translate Message</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10}>
              <X size={18} color="#9A8FB8" />
            </Pressable>
          </View>

          <View style={styles.quoteBox}>
            <Text style={styles.quoteLabel}>Original message (always preserved)</Text>
            <Text style={styles.quoteText} numberOfLines={3}>
              {originalText}
            </Text>
          </View>

          <Text style={styles.label}>Translate to</Text>
          <View style={styles.langRow}>
            {TARGETS.map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                onPress={() => setTarget(t.id)}
                style={[styles.chip, target === t.id && styles.chipActive]}
              >
                <Text style={[styles.chipText, target === t.id && styles.chipTextActive]}>{t.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.privacyText}>
            Consent required: only this single decrypted message will be processed for translation. Other messages are never sent, nothing is stored on servers, and the original message stays intact.
          </Text>

          {!!error && <Text style={styles.errorText}>{error}</Text>}

          <Pressable
            accessibilityRole="button"
            disabled={loading}
            onPress={() => void handleTranslate()}
            style={[styles.primaryBtn, loading && { opacity: 0.7 }]}
          >
            {loading ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.primaryBtnText}>Allow & Translate</Text>
            )}
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(8,6,18,0.75)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: "#17112B",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    padding: 18,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
  quoteBox: { backgroundColor: "rgba(255,255,255,0.05)", borderRadius: 12, padding: 10, marginBottom: 12 },
  quoteLabel: { color: "#9A8FB8", fontSize: 10, fontWeight: "700", marginBottom: 4, textTransform: "uppercase" },
  quoteText: { color: "#E5DDF5", fontSize: 13, lineHeight: 18 },
  label: { color: "#B9AECE", fontSize: 12, fontWeight: "600", marginBottom: 8 },
  langRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  chipActive: { backgroundColor: "rgba(124,92,255,0.28)", borderColor: "#7C5CFF" },
  chipText: { color: "#B9AECE", fontSize: 12, fontWeight: "600" },
  chipTextActive: { color: "#FFFFFF" },
  privacyText: { color: "#9A8FB8", fontSize: 11, lineHeight: 16, marginBottom: 12 },
  errorText: { color: "#FF6B9A", fontSize: 12, marginBottom: 10 },
  primaryBtn: { backgroundColor: "#7C5CFF", borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  primaryBtnText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },
});
