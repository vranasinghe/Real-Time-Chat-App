import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { BlurredPrivateImage } from "@/components/PrivateImage";
import { PhotoButton, PrivatePhotoViewer } from "@/components/PrivatePhotoViewer";
import { SafetyActions } from "@/components/SafetyActions";
import { setSharing, useMatchPhotos } from "@/lib/privatePhotos";

/** Inside a match's profile: the photos they share, and the button that shares mine with them. */
export function MatchPrivatePhotos({ matchId, userId, name, onLeave }: {
  matchId: string; userId: string; name: string; onLeave: () => void;
}) {
  const { data, error, reload } = useMatchPhotos(matchId);
  const [viewedId, setViewedId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  // Derived from the current list, so the open photo closes by itself when sharing stops.
  const viewed = data?.photos.find(photo => photo.id === viewedId) ?? null;
  // Forget it too, or it would open again on its own if they share later.
  useEffect(() => { if (viewedId && !viewed) setViewedId(null); }, [viewedId, viewed]);

  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await setSharing(matchId, on);
      setConfirming(false);
      await reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>Private photos</Text>
        {error ? <>
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
          <PhotoButton label="Try again" onPress={reload} />
        </> : <ActivityIndicator color="#7C5CFF" accessibilityLabel="Loading private photos" />}
      </View>
    );
  }

  const count = data.my_count;
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>{name}’s private photos</Text>
      {data.photos.length ? (
        <View style={styles.grid}>
          {data.photos.map((photo, index) => (
            <Pressable key={photo.id} accessibilityRole="button" accessibilityLabel={`View private photo ${index + 1} from ${name}`}
              onPress={() => setViewedId(photo.id)} style={styles.tile}>
              <BlurredPrivateImage size="tile" uri={photo.url} style={StyleSheet.absoluteFill} contentFit="cover" />
            </Pressable>
          ))}
        </View>
      ) : <Text style={styles.muted}>{name} hasn’t shared private photos.</Text>}

      <Text accessibilityRole="header" style={styles.heading}>Your private photos ({count})</Text>
      {data.sharing ? <>
        <Text style={styles.muted}>{name} can see your private photos, including any you add later.</Text>
        <PhotoButton label={busy ? "Stopping…" : "Stop sharing"} disabled={busy} onPress={() => change(false)} />
      </> : count === 0 ? (
        <PhotoButton label="Add private photos" onPress={() => { onLeave(); router.push("/profile/edit-profile"); }} />
      ) : confirming ? <>
        <Text style={styles.muted}>
          {name} will see {count === 1 ? "your photo" : `all ${count} photos`} and any you add later. You can stop sharing at any time, but {name} could take a screenshot.
        </Text>
        <PhotoButton label={busy ? "Sharing…" : "Share photos"} tone="primary" disabled={busy} onPress={() => change(true)} />
        <PhotoButton label="Cancel" disabled={busy} onPress={() => setConfirming(false)} />
      </> : <PhotoButton label={`Share with ${name}`} tone="primary" onPress={() => setConfirming(true)} />}
      {!!problem && <Text accessibilityRole="alert" style={styles.error}>{problem}</Text>}

      <PrivatePhotoViewer uri={reportId ? null : viewed?.url ?? null} label={`Private photo from ${name}`} onClose={() => setViewedId(null)}>
        <PhotoButton label="Report photo" onPress={() => setReportId(viewedId)} />
      </PrivatePhotoViewer>
      <Modal visible={reportId !== null} transparent animationType="fade" onRequestClose={() => setReportId(null)}>
        <View style={styles.backdrop}>
          <View accessibilityViewIsModal style={styles.sheet}>
            {reportId && <SafetyActions userId={userId} matchId={matchId} privatePhotoId={reportId} name={name}
              onClose={() => setReportId(null)} onConnectionEnded={onLeave} />}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 12 },
  heading: { color: "#FFFFFF", fontSize: 19, marginTop: 4, fontFamily: "SpaceGrotesk_600SemiBold" },
  muted: { color: "#B9AECE", fontSize: 15, lineHeight: 22, fontFamily: "Inter_400Regular" },
  error: { color: "#FF9BB9", fontSize: 14, fontFamily: "Inter_400Regular" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { width: 96, height: 128, borderRadius: 14, overflow: "hidden", backgroundColor: "#1B1035" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "center", alignItems: "center", padding: 16 },
  sheet: { width: "100%", maxWidth: 480, maxHeight: "90%", borderRadius: 20, backgroundColor: "#1B1035", overflow: "hidden" },
});
