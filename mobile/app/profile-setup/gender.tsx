import React, { useEffect, useState } from "react";
import { GhostButton } from "@/components/PrimaryButton";
import { ChoiceChips, ProfileDiscoveryFields, type ProfileDiscovery } from "@/components/ProfileDiscoveryFields";
import { OnboardingShell, goToNextStep } from "@/components/onboarding/OnboardingShell";
import { useOnboarding } from "@/lib/onboardingStore";
import { GENDER_LABELS, INTERESTED_IN_LABELS } from "@/lib/onboardingApi";

export default function ConnectionSetupScreen() {
  const { state, save } = useOnboarding();
  const [gender, setGender] = useState("");
  const [lookingFor, setLookingFor] = useState("");
  const [details, setDetails] = useState<ProfileDiscovery>({ city: "", languages: [], relationship_intention: null });
  const [showDetails, setShowDetails] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!state) return;
    const profile = state.profile;
    setGender(profile.gender ?? "");
    setLookingFor(profile.looking_for ?? "");
    setDetails({ city: profile.city ?? "", languages: profile.languages ?? [], relationship_intention: profile.relationship_intention });
    setShowDetails(!!(profile.city || profile.languages?.length || profile.relationship_intention));
  }, [state]);

  const submit = async () => {
    if (!gender || !lookingFor || loading) return;
    setLoading(true);
    setError("");
    try {
      goToNextStep(await save("connection", { gender, looking_for: lookingFor, ...details }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save your profile.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <OnboardingShell step="gender" title="Who would you like to meet?" onNext={submit}
      canNext={!!gender && !!lookingFor} loading={loading} error={error}>
      <ChoiceChips label="My gender" labels={GENDER_LABELS} values={[gender]} onSelect={setGender} />
      <ChoiceChips label="I’d like to meet" labels={INTERESTED_IN_LABELS} values={[lookingFor]} onSelect={setLookingFor} />
      {showDetails ? <ProfileDiscoveryFields value={details} onChange={setDetails} /> :
        <GhostButton label="Add city, languages or intention" onPress={() => setShowDetails(true)} />}
    </OnboardingShell>
  );
}
