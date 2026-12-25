import { useEffect, useState } from "react";
import { ActivityIndicator, Modal, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { GhostButton, PrimaryButton } from "@/components/PrimaryButton";
import { ChoiceChips } from "@/components/ProfileDiscoveryFields";
import { TextField } from "@/components/TextField";
import { EMPTY_FILTERS, LANGUAGE_LABELS, type DiscoveryFilters } from "@/lib/discovery";
import { getOnboarding, INTENTION_LABELS, saveOnboardingStep } from "@/lib/onboardingApi";
import { useAppStore } from "@/lib/store";

export function DiscoveryFilterDialog({ onClose }: { onClose: () => void }) {
  const demo = useAppStore(s => !!s.user?.is_demo);
  const [filters, setFilters] = useState<DiscoveryFilters>(EMPTY_FILTERS);
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [loading, setLoading] = useState(!demo);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(demo);
  const [attempt, setAttempt] = useState(0);

  const fill = (value: DiscoveryFilters) => {
    setFilters(value);
    setMin(value.min_age?.toString() ?? "");
    setMax(value.max_age?.toString() ?? "");
  };

  useEffect(() => {
    if (demo) {
      fill(useAppStore.getState().demoDiscoveryFilters ?? EMPTY_FILTERS);
      return;
    }
    let open = true;
    setLoading(true);
    setError("");
    getOnboarding().then(state => {
      if (!open) return;
      fill(state.discovery_filters ?? EMPTY_FILTERS);
      setReady(true);
    }).catch(err => {
      if (open) setError(err instanceof Error ? err.message : "Could not load your filters.");
    }).finally(() => { if (open) setLoading(false); });
    return () => { open = false; };
  }, [demo, attempt]);

  const apply = async () => {
    const validAge = (value: string) => !value || (/^\d{2}$/.test(value) && Number(value) >= 18 && Number(value) <= 99);
    if (!validAge(min) || !validAge(max) || (min && max && Number(min) > Number(max))) {
      setError("Use ages 18–99, with the minimum at or below the maximum.");
      return;
    }
    setError("");
    setSaving(true);
    const accountId = useAppStore.getState().user?.id;
    const next = { ...filters, min_age: min ? Number(min) : null, max_age: max ? Number(max) : null, city: filters.city?.trim() || null };
    try {
      if (demo) useAppStore.setState({ demoDiscoveryFilters: next });
      else await saveOnboardingStep("preferences", { ...next });
      if (useAppStore.getState().user?.id !== accountId) return;
      await useAppStore.getState().fetchDiscoveryProfiles(true);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply your filters.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal animationType="slide" onRequestClose={() => { if (!saving) onClose(); }}>
      <SafeAreaView className="flex-1 bg-bg-base">
        <ScrollView className="flex-1 px-5" contentContainerStyle={{ paddingVertical: 20 }} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" className="text-white text-2xl font-display font-bold mb-2">Discovery filters</Text>
          <Text className="text-text-secondary font-sans mb-5">
            These filters apply to Explore and the swipe deck.{demo ? " Demo changes apply to this session." : ""}
          </Text>
          {loading ? <ActivityIndicator color="#7C5CFF" /> : ready && (
            <>
              <View className="flex-row gap-3">
                <View className="flex-1"><TextField label="Minimum age" placeholder="Any" value={min} onChangeText={setMin}
                  keyboardType="number-pad" maxLength={2} editable={!saving} /></View>
                <View className="flex-1"><TextField label="Maximum age" placeholder="Any" value={max} onChangeText={setMax}
                  keyboardType="number-pad" maxLength={2} editable={!saving} /></View>
              </View>
              <TextField label="City" placeholder="Any city" value={filters.city ?? ""}
                onChangeText={city => setFilters({ ...filters, city })} maxLength={80} editable={!saving} />
              <ChoiceChips label="Spoken language" labels={{ any: "Any", ...LANGUAGE_LABELS }} values={[filters.language ?? "any"]}
                onSelect={language => { if (!saving) setFilters({ ...filters, language: language === "any" ? null : language }); }} />
              <ChoiceChips label="Relationship intention" labels={{ any: "Any", ...INTENTION_LABELS }} values={[filters.relationship_intention ?? "any"]}
                onSelect={intention => { if (!saving) setFilters({ ...filters, relationship_intention: intention === "any" ? null : intention }); }} />
            </>
          )}
          {error ? <Text accessibilityRole="alert" className="text-like font-sans mb-3">{error}</Text> : null}
          {ready && !loading ? (
            <>
              <PrimaryButton label="Apply filters" onPress={apply} loading={saving} />
              <GhostButton label="Clear selections" disabled={saving} onPress={() => { fill(EMPTY_FILTERS); setError(""); }} />
            </>
          ) : !loading && <PrimaryButton label="Try again" onPress={() => setAttempt(n => n + 1)} />}
          <GhostButton label="Cancel" disabled={saving} onPress={onClose} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
