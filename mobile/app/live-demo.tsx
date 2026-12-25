import React, { useEffect, useState } from "react";
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { ArrowLeft, Smartphone } from "lucide-react-native";
import { PrimaryButton, GhostButton } from "@/components/PrimaryButton";
import { apiJson } from "@/lib/api";
import { useAppStore, type LiveDemoRoom, type LiveDemoStatus } from "@/lib/store";

const PERSONA_NAMES = { alex: "Alex", elena: "Elena", ivy: "Ivy" };

/** Web only. Some browsers, embedded ones above all, refuse the Clipboard API, so fall back to the older copy command. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Blocked or not available: try the fallback.
  }
  const focused = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  focused?.focus();
  if (!copied) throw new Error("Your browser blocked copying. Select the link above and copy it yourself.");
}

export default function LiveDemoScreen() {
  const insets = useSafeAreaInsets();
  const { getLiveDemoStatus, signInLiveDemo, joinLiveDemo, resetLiveDemo, demoEnded, isInitialized } = useAppStore();
  const user = useAppStore(s => s.user);
  const [status, setStatus] = useState<LiveDemoStatus | null>(null);
  const [room, setRoom] = useState<LiveDemoRoom | null>(null);
  const [incoming, setIncoming] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      const readInvite = () => {
        const invite = new URLSearchParams(window.location.hash.slice(1)).get("invite");
        setIncoming(invite);
        setError("");
        if (invite) useAppStore.setState({ demoEnded: false });
      };
      readInvite();
      window.addEventListener("hashchange", readInvite);
      window.addEventListener("popstate", readInvite);
      return () => {
        window.removeEventListener("hashchange", readInvite);
        window.removeEventListener("popstate", readInvite);
      };
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError("");
    setLink("");
    async function load() {
      try {
        const demoStatus = await getLiveDemoStatus();
        if (!mounted) return;
        setStatus(demoStatus);
        if (demoStatus.enabled && user?.is_demo && isInitialized) {
          const current = await apiJson<LiveDemoRoom>("/api/auth/demo/current");
          if (mounted) setRoom(current);
        } else if (mounted) setRoom(null);
      } catch (err) {
        if (mounted) setError(err instanceof Error ? err.message : "Could not open the demo.");
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void load();
    return () => { mounted = false; };
  }, [getLiveDemoStatus, user?.id, user?.is_demo, isInitialized, attempt]);

  const openChat = (current: LiveDemoRoom, replace = false) => {
    const target = { pathname: "/chat-thread" as const, params: { matchId: current.matchId } };
    if (replace) router.replace(target);
    else router.push(target);
  };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const forgetInvite = () => {
    setIncoming(null);
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  };

  const join = () => run(async () => {
    if (!incoming) return;
    const current = await joinLiveDemo(incoming);
    forgetInvite();
    openChat(current, true);
  });

  const invite = () => run(async () => {
    const nativeOrigin = status?.webOrigin;
    const origin = Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : nativeOrigin;
    if (!origin) throw new Error("Open Dateza in a web browser to create a link.");
    const result = await apiJson<{ invite: string }>("/api/auth/demo/invite", { method: "POST" });
    setCopied(false);
    setLink(`${origin}/live-demo#invite=${encodeURIComponent(result.invite)}`);
  });

  const share = () => run(async () => {
    if (Platform.OS === "web") {
      await copyText(link);
      setCopied(true);
    } else {
      await Share.share({ message: link });
    }
  });

  const reset = () => run(async () => {
    const current = await resetLiveDemo();
    setRoom(current);
    setLink("");
    setConfirmReset(false);
  });

  const goBack = () => router.canGoBack() ? router.back() : router.replace("/");

  if (demoEnded && !incoming) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top + 40 }]}>
        <View style={[styles.content, styles.controls]}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.title}>Demo ended</Text>
          <Text style={styles.subtitle}>
            This room was reset or expired. Ask the host for a new invite or start your own demo.
          </Text>
          <PrimaryButton label="Start a new demo" onPress={() => useAppStore.setState({ demoEnded: false })} />
          <GhostButton label="Back to welcome" onPress={() => {
            useAppStore.setState({ demoEnded: false });
            router.replace("/");
          }} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 12 }]}>
      <Pressable onPress={goBack} hitSlop={16} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Go back">
        <ArrowLeft size={22} color="#FFFFFF" strokeWidth={2.5} />
      </Pressable>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text accessibilityRole="header" style={styles.title}>{incoming ? "Join a live demo" : "Private live demo"}</Text>
        <Text style={styles.subtitle}>{incoming ?
          "Use the invitation to join the other persona and chat with the host." :
          "Try Dateza on two devices: Alex chats with Elena or Ivy. No sign-up needed."}</Text>

        <View style={styles.steps}>
          <Smartphone size={18} color="#7C5CFF" />
          <Text style={styles.stepsText}>{room ?
            `You’re ${PERSONA_NAMES[room.persona]}. This room expires ${new Date(room.expiresAt).toLocaleString()}.` :
            "Each room has its own chat, profiles and activity. Use sample information only."}</Text>
        </View>

        {(loading || !isInitialized) && <ActivityIndicator color="#7C5CFF" />}
        {!loading && status?.enabled === false && (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>Live demo is currently unavailable.</Text>
            <GhostButton label="Open offline demo" onPress={() => router.replace("/demo")} />
          </View>
        )}
        {!loading && isInitialized && status?.enabled && (incoming ? (
          <>
            <PrimaryButton label="Join demo chat" loading={busy} onPress={join} />
            <GhostButton label="Use my own demo" disabled={busy} onPress={forgetInvite} />
          </>
        ) : room ? (
          <View style={styles.controls}>
            <PrimaryButton label="Open live chat" disabled={busy} onPress={() => openChat(room)} />
            {room.isHost && (
              <>
                <GhostButton label={link ? "Replace invite link" : "Create second-device link"} disabled={busy} onPress={invite} />
                {!!link && (
                  <View style={styles.notice}>
                    <Text style={styles.noticeText}>Open this one-use link on a second device. A new link replaces the previous one.</Text>
                    <Text selectable style={styles.link}>{link}</Text>
                    <PrimaryButton label={Platform.OS === "web" ? (copied ? "Copied" : "Copy link") : "Share link"} disabled={busy} onPress={share} />
                  </View>
                )}
                {confirmReset ? (
                  <View style={styles.notice}>
                    <Text style={styles.noticeText}>Reset this demo? It clears the chat, disconnects the other device and starts a fresh room.</Text>
                    <PrimaryButton label="Confirm reset" loading={busy} onPress={reset} />
                    <GhostButton label="Cancel reset" disabled={busy} onPress={() => setConfirmReset(false)} />
                  </View>
                ) : <GhostButton label="Reset demo" disabled={busy} onPress={() => setConfirmReset(true)} />}
              </>
            )}
            <GhostButton label="Explore demo profiles" disabled={busy} onPress={() => router.push("/(tabs)/explore")} />
          </View>
        ) : !user?.is_demo ? status.personas.map(persona => (
          <Pressable key={persona.key} accessibilityRole="button" disabled={busy}
            onPress={() => run(async () => { setRoom(await signInLiveDemo(persona.key)); })}
            style={({ pressed }) => [styles.card, pressed && styles.cardPressed, busy && styles.cardDimmed]}>
            <Image source={{ uri: persona.photo }} style={styles.avatar} />
            <View style={styles.cardBody}>
              <Text style={styles.cardName}>Start as {persona.name.replace(" (Demo)", "")}</Text>
            </View>
          </Pressable>
        )) : null)}

        {error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
        {!loading && !room && (error && !incoming) ? <GhostButton label="Try again" onPress={() => setAttempt(n => n + 1)} /> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0E0720" },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    marginLeft: 16,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  content: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 48, maxWidth: 520, width: "100%", alignSelf: "center" },
  title: { color: "#FFFFFF", fontFamily: "SpaceGrotesk_700Bold", fontSize: 30, marginBottom: 8 },
  subtitle: { color: "#9A8FB8", fontFamily: "Inter_400Regular", fontSize: 15, lineHeight: 22 },
  steps: {
    flexDirection: "row",
    gap: 10,
    alignItems: "flex-start",
    backgroundColor: "rgba(124, 92, 255, 0.1)",
    borderColor: "rgba(124, 92, 255, 0.3)",
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    marginTop: 20,
    marginBottom: 24,
  },
  stepsText: { flex: 1, color: "#E4DEFF", fontFamily: "Inter_500Medium", fontSize: 14, lineHeight: 20 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: "#1B1035",
    borderColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderRadius: 20,
    padding: 14,
    marginBottom: 14,
  },
  cardPressed: { backgroundColor: "#24164A", borderColor: "#7C5CFF" },
  cardDimmed: { opacity: 0.5 },
  avatar: { width: 60, height: 60, borderRadius: 30, backgroundColor: "#2A1C52" },
  cardBody: { flex: 1 },
  cardName: { color: "#FFFFFF", fontFamily: "Inter_700Bold", fontSize: 16, marginBottom: 4 },
  notice: {
    backgroundColor: "#1B1035",
    borderColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    marginTop: 8,
  },
  noticeText: { color: "#E4DEFF", fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 21 },
  controls: { gap: 10 },
  link: { color: "#C7B8FF", marginVertical: 12, fontSize: 13 },
  errorText: { color: "#FF8FB1", fontFamily: "Inter_500Medium", fontSize: 14, marginTop: 4 },
});
