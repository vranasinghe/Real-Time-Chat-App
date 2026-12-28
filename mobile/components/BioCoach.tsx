import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Sparkles } from "lucide-react-native";
import { GhostButton } from "@/components/PrimaryButton";
import { TextField } from "@/components/TextField";
import { keepOwnText, type BioOption } from "@/lib/aiDrafts";
import { suggestBios, useAiEnabled } from "@/lib/aiWriting";

const QUESTIONS = ["What do you do on a day off?", "What would a friend say about you?"];
const LABELS = { funny: "Funny", sincere: "Sincere", short: "Short" };

/** Drafts a bio from two answers. Picking a draft only fills the bio box; the member edits and saves it. */
export function BioCoach({ bio, onPick }: { bio: string; onPick: (text: string) => void }) {
  const enabled = useAiEnabled();
  const [open, setOpen] = useState(false);
  const [answers, setAnswers] = useState(["", ""]);
  const [options, setOptions] = useState<BioOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  if (!enabled) return null;

  const write = async () => {
    setLoading(true);
    setError("");
    try {
      const drafts = (await suggestBios(answers, bio.trim())).map(({ style, text }) => ({ label: LABELS[style], text }));
      setOptions([...drafts, ...keepOwnText(options, bio).filter(o => o.label === "Yours")]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "We could not write suggestions right now. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  // Their own text goes on the list first, so trying a draft never loses it.
  const pick = (text: string) => {
    setOptions(keepOwnText(options, bio));
    onPick(text);
  };

  if (!open) {
    return (
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" className="flex-row items-center self-start min-h-[44px] mb-4 active:opacity-60">
        <Sparkles size={18} color="#A996FF" />
        <Text className="text-[#A996FF] font-sansMedium text-[15px] ml-2">Help me write</Text>
      </Pressable>
    );
  }
  const canWrite = [...answers, bio].some(text => text.trim());
  return (
    <View className="mb-6">
      {QUESTIONS.map((question, i) => (
        <TextField key={question} label={question} value={answers[i]} maxLength={300} multiline
          onChangeText={text => setAnswers(current => current.map((a, j) => (j === i ? text : a)))} />
      ))}
      <Text className="text-text-secondary font-sans text-[13px] leading-5 mb-3">
        Your answers, bio and interests are sent to our AI provider, Anthropic.
      </Text>
      <GhostButton label={options.length ? "Write 3 more" : "Write 3 bios"} onPress={write} loading={loading} disabled={!canWrite} />
      {!!error && <Text accessibilityRole="alert" className="text-[#FF8FB1] font-sans text-[14px] leading-5 mt-3">{error}</Text>}
      {options.length > 0 && (
        <View accessibilityRole="radiogroup" accessibilityLabel="Bio suggestions" className="mt-4">
          <Text className="text-text-secondary font-sans text-[13px] mb-2">Pick one, then change it in the bio box.</Text>
          {options.map(({ label, text }, i) => {
            const chosen = text === bio.trim();
            return (
              <Pressable key={i} onPress={() => pick(text)} accessibilityRole="radio" aria-checked={chosen}
                className={`rounded-2xl border px-4 py-3 mb-2 bg-bg-surface active:opacity-80 ${chosen ? "border-primary" : "border-white/10"}`}>
                <Text className="text-[#A996FF] font-sansMedium text-[13px] mb-1">{label}</Text>
                <Text className="text-white font-sans text-[15px] leading-[22px]">{text}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}
