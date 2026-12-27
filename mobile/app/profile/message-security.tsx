import React, { useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { KeyboardAvoid } from "@/components/common/KeyboardAvoid";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { GhostButton, PrimaryButton } from "@/components/PrimaryButton";
import { TextField } from "@/components/TextField";
import { copyText } from "@/lib/copyText";
import { useEncryption } from "@/lib/e2ee";
import { useAppStore } from "@/lib/store";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

function Paragraph({ children }: { children: React.ReactNode }) {
  return <Text className="text-text-secondary font-sans text-[15px] leading-6 mb-5">{children}</Text>;
}

export default function MessageSecurityScreen() {
  // Opened by "Log out" when the code is not saved yet: signing out of a browser removes the keys.
  const leaving = useLocalSearchParams<{ leaving?: string }>().leaving === "1";
  const status = useEncryption(s => s.status);
  const isLiveDemo = useAppStore(s => !!s.user?.is_demo);

  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      <KeyboardAvoid>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }} className="px-6 py-6">
          <View className="w-full flex-row items-center mb-6">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/profile"))}
              hitSlop={15}
              className="py-2 pr-4 active:opacity-60"
            >
              <ArrowLeft size={24} color="#FFFFFF" />
            </Pressable>
            <Text accessibilityRole="header" className="text-white text-2xl font-bold font-display">Message security</Text>
          </View>

          {status === "needs-code" ? <EnterCode />
            : status !== "ready" ? <Paragraph>{status === "error" ? "We could not set up message encryption. Check your connection and open this page again." : "Setting up encryption…"}</Paragraph>
            : isLiveDemo ? <Paragraph>Messages in this demo are end-to-end encrypted. The key lives only in this demo session, so there is no recovery code.</Paragraph>
            : <YourCode leaving={leaving} />}
        </ScrollView>
      </KeyboardAvoid>
    </SafeAreaView>
  );
}

function YourCode({ leaving }: { leaving: boolean }) {
  const code = useEncryption(s => s.code);
  const codeSaved = useEncryption(s => s.codeSaved);
  const signOut = useAppStore(s => s.signOut);
  const [shown, setShown] = useState(!codeSaved);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const confirmSaved = async () => {
    setBusy(true);
    try {
      await useEncryption.getState().confirmCodeSaved();
      if (leaving) {
        await signOut();
        router.replace("/auth/sign-in");
      } else {
        setShown(false);
        setNotice("Saved. You can see the code again here at any time on this device.");
      }
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Paragraph>
        {leaving
          ? "Save your recovery code before you log out. Logging out removes your keys from this browser, and only this code brings your messages back."
          : "Your messages are end-to-end encrypted. Only you and the person you write to can read them. On a new device, this recovery code opens your messages again."}
      </Paragraph>
      {shown ? (
        <Text selectable accessibilityLabel={`Recovery code ${code}`}
          className="text-white text-center bg-bg-surface border border-white/10 rounded-2xl p-5 mb-5 text-[20px] leading-9"
          style={{ fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}>
          {code}
        </Text>
      ) : (
        <View className="mb-5"><GhostButton label="Show recovery code" onPress={() => setShown(true)} /></View>
      )}
      <Paragraph>
        Write it down or keep it in a password manager. Do not share it. Dateza does not have it, so if you lose both this device and the code, nobody can bring your messages back.
      </Paragraph>
      {!!notice && <Text accessibilityLiveRegion="polite" className="text-white font-sans text-[14px] leading-5 mb-5">{notice}</Text>}
      <View style={{ gap: 12 }}>
        {(leaving || !codeSaved) && <PrimaryButton label={leaving ? "I saved it, log out" : "I saved my code"} loading={busy} onPress={confirmSaved} />}
        {shown && code && Platform.OS === "web" && (
          <GhostButton label="Copy code" onPress={() => copyText(code).then(() => setNotice("Code copied."), e => setNotice(messageOf(e)))} />
        )}
      </View>
    </>
  );
}

function EnterCode() {
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Paragraph>Your messages are locked on this device. Enter your recovery code to read them. You can see the code on a device where you already use Dateza, under Profile, Message security.</Paragraph>
      <TextField label="Recovery code" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" value={input} onChangeText={setInput}
        autoCapitalize="characters" autoCorrect={false} autoComplete="off" />
      {!!error && <Text accessibilityRole="alert" className="text-like font-sans text-[14px] leading-5 mb-4">{error}</Text>}
      <View style={{ gap: 12 }}>
        <PrimaryButton label="Unlock messages" loading={busy} disabled={!input.trim()} onPress={() => run(() => useEncryption.getState().restore(input))} />
        <GhostButton label="I lost my code" disabled={busy} onPress={() => setConfirmReset(true)} />
      </View>
      <ConfirmSheet
        visible={confirmReset}
        title="Start with a new key?"
        description="You can send and receive messages again, but your older encrypted messages will stay locked on this device. You will get a new recovery code, and your matches will be told that your key changed."
        actionLabel="Use a new key"
        onAction={() => { setConfirmReset(false); void run(() => useEncryption.getState().reset()); }}
        onCancel={() => setConfirmReset(false)}
      />
    </>
  );
}
