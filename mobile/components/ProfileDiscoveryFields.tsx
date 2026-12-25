import { Text, View } from "react-native";
import { Chip } from "@/components/Chip";
import { TextField } from "@/components/TextField";
import { LANGUAGE_LABELS } from "@/lib/discovery";
import { INTENTION_LABELS } from "@/lib/onboardingApi";

export function ChoiceChips({ label, labels, values, onSelect, multiple = false }: {
  label: string;
  labels: Record<string, string>;
  values: string[];
  onSelect: (value: string) => void;
  multiple?: boolean;
}) {
  return (
    <View className="mb-4">
      <Text className="text-white font-sans font-semibold mb-2">{label}</Text>
      <View className="flex-row flex-wrap">
        {Object.entries(labels).map(([value, text]) => (
          <Chip key={value} label={text} active={values.includes(value)} accessibilityRole={multiple ? "checkbox" : "button"}
            accessibilityState={multiple ? { checked: values.includes(value) } : { selected: values.includes(value) }}
            onPress={() => onSelect(value)} />
        ))}
      </View>
    </View>
  );
}

export type ProfileDiscovery = { city: string; languages: string[]; relationship_intention: string | null };

export function ProfileDiscoveryFields({ value, onChange }: {
  value: ProfileDiscovery;
  onChange: (value: ProfileDiscovery) => void;
}) {
  const { city, languages, relationship_intention } = value;
  return (
    <>
      <TextField label="City (optional)" placeholder="e.g. Colombo" value={city} maxLength={80} autoCapitalize="words"
        onChangeText={next => onChange({ ...value, city: next })} />
      <Text className="text-text-secondary font-sans text-[13px] mb-4">Your city and the choices below are visible on your profile.</Text>
      <ChoiceChips label="Languages I speak (optional)" labels={LANGUAGE_LABELS} values={languages} multiple
        onSelect={language => onChange({ ...value, languages: languages.includes(language) ?
          languages.filter(item => item !== language) : [...languages, language] })} />
      <ChoiceChips label="Relationship intention (optional)" labels={INTENTION_LABELS}
        values={relationship_intention ? [relationship_intention] : []}
        onSelect={intention => onChange({ ...value, relationship_intention: relationship_intention === intention ? null : intention })} />
    </>
  );
}
