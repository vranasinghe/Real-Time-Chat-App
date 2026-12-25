import { Redirect } from "expo-router";
import { useAppStore } from "@/lib/store";

export default function LanguageSetupScreen() {
  const complete = useAppStore(state => state.profileSetupComplete);
  return <Redirect href={complete ? "/profile/edit-profile" : "/profile-setup/gender"} />;
}
