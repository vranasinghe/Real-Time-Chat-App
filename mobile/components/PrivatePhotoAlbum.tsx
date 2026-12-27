import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Plus } from "lucide-react-native";
import { BlurredPrivateImage } from "@/components/PrivateImage";
import { PhotoButton, PrivatePhotoViewer } from "@/components/PrivatePhotoViewer";
import { pickProfileImage } from "@/lib/imagePicker";
import { addPrivatePhoto, getAlbum, removePrivatePhoto, type PrivateAlbum } from "@/lib/privatePhotos";

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong. Try again.");

/** The member's own private photos: add, view and remove. Sharing happens per match, from the chat. */
export function PrivatePhotoAlbum() {
  const [album, setAlbum] = useState<PrivateAlbum | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [viewedId, setViewedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const next = await getAlbum();
    if (mounted.current) setAlbum(next);
  }, []);

  // Alert dialogs do nothing on web, so problems are shown inside the section instead.
  const run = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      if (mounted.current) setError(messageOf(err));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void run(load);
    return () => { mounted.current = false; };
  }, [run, load]);

  const add = () => run(async () => {
    const photo = await pickProfileImage();
    if (!photo) return;
    await addPrivatePhoto(photo);
    await load();
  });
  const closeViewer = () => { setViewedId(null); setConfirming(false); };
  const remove = (id: string) => run(async () => {
    try {
      await removePrivatePhoto(id);
    } finally {
      closeViewer();
    }
    await load();
  });

  const photos = album?.photos ?? [];
  const viewed = photos.find(photo => photo.id === viewedId) ?? null;
  const shared = album?.shared_with ?? 0;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        Private photos{album ? ` (${photos.length}/${album.maximum})` : ""}
      </Text>
      <Text style={styles.muted}>Only matches you share with can see these. Share from the chat by opening their profile.</Text>
      <View style={styles.grid}>
        {photos.map((photo, index) => (
          <Pressable key={photo.id} accessibilityRole="button" accessibilityLabel={`View private photo ${index + 1}`}
            onPress={() => setViewedId(photo.id)} style={styles.tile}>
            <BlurredPrivateImage size="tile" uri={photo.url} style={StyleSheet.absoluteFill} contentFit="cover" />
          </Pressable>
        ))}
        {album && photos.length < album.maximum && (
          <Pressable accessibilityRole="button" accessibilityLabel="Add a private photo" disabled={busy} onPress={add} style={[styles.tile, styles.add]}>
            {busy ? <ActivityIndicator color="#FFFFFF" /> : <Plus size={24} color="#C7B8FF" />}
          </Pressable>
        )}
        {!album && busy && <ActivityIndicator color="#7C5CFF" accessibilityLabel="Loading private photos" />}
      </View>
      {shared > 0 && (
        <Text style={styles.shared}>
          Shared with {shared} {shared === 1 ? "match" : "matches"}. New photos are visible to {shared === 1 ? "that match" : "them"} too.
        </Text>
      )}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!album && !busy && <PhotoButton label="Try again" onPress={() => run(load)} />}

      <PrivatePhotoViewer uri={viewed?.url ?? null} label="Your private photo" onClose={closeViewer}>
        {confirming ? <>
          <Text style={styles.confirm}>Remove this photo? Everyone you share with will stop seeing it.</Text>
          <PhotoButton label={busy ? "Removing…" : "Remove photo"} tone="danger" disabled={busy} onPress={() => viewed && remove(viewed.id)} />
          <PhotoButton label="Keep photo" disabled={busy} onPress={() => setConfirming(false)} />
        </> : <PhotoButton label="Remove photo" onPress={() => setConfirming(true)} />}
      </PrivatePhotoViewer>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 12 },
  heading: { color: "#FFFFFF", fontSize: 18, fontFamily: "SpaceGrotesk_600SemiBold" },
  muted: { color: "#B9AECE", fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular" },
  shared: { color: "#D2C6FF", fontSize: 14, lineHeight: 20, fontFamily: "Inter_500Medium" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { width: 96, height: 128, borderRadius: 14, overflow: "hidden", backgroundColor: "#1B1035" },
  add: { alignItems: "center", justifyContent: "center", borderWidth: 1, borderStyle: "dashed", borderColor: "#7C5CFF" },
  confirm: { color: "#FFFFFF", fontSize: 15, lineHeight: 21, textAlign: "center", fontFamily: "Inter_400Regular" },
  error: { color: "#FF9BB9", fontSize: 14, fontFamily: "Inter_400Regular" },
});
