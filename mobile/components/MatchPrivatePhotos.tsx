import React, { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { Check, Clock, EyeOff, Lock } from "lucide-react-native";
import { BlurredPrivateImage } from "@/components/PrivateImage";
import { PhotoButton, PrivatePhotoViewer } from "@/components/PrivatePhotoViewer";
import { SafetyActions } from "@/components/SafetyActions";
import {
  consumeViewOncePhoto,
  formatExpiryRemaining,
  revokeSinglePhoto,
  setSharing,
  shareSinglePhoto,
  useMatchPhotos,
  type ExpiryHours,
  type OwnedMatchPhoto,
  type PrivatePhoto,
} from "@/lib/privatePhotos";

const EXPIRY_OPTIONS: { label: string; value: ExpiryHours }[] = [
  { label: "No expiry", value: null },
  { label: "1h", value: 1 },
  { label: "24h", value: 24 },
  { label: "7d", value: 168 },
];

/** Inside a match's profile: partner's shared photos (incl. view-once/expiring) + per-photo or full-album sharing controls. */
export function MatchPrivatePhotos({ matchId, userId, name, onLeave }: {
  matchId: string; userId: string; name: string; onLeave: () => void;
}) {
  const { data, error, reload } = useMatchPhotos(matchId);

  // Standard viewer state (derived from live list so revoking closes immediately)
  const [viewedId, setViewedId] = useState<string | null>(null);
  // Ephemeral view-once reveal state (in memory only; discarded when closed)
  const [ephemeralView, setEphemeralView] = useState<{ photoId: string; dataUri: string } | null>(null);
  const [consumingId, setConsumingId] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);

  // Owner sharing controls
  const [selectedMyId, setSelectedMyId] = useState<string | null>(null);
  const [viewOnce, setViewOnce] = useState(false);
  const [expiresInHours, setExpiresInHours] = useState<ExpiryHours>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const viewed = data?.photos.find(photo => photo.id === viewedId && !photo.view_once) ?? null;
  useEffect(() => { if (viewedId && !viewed) setViewedId(null); }, [viewedId, viewed]);

  const myPhotos: OwnedMatchPhoto[] = data?.my_photos ?? [];
  const selectedMyPhoto = myPhotos.find(p => p.id === selectedMyId) ?? null;
  useEffect(() => {
    if (selectedMyId && !selectedMyPhoto) setSelectedMyId(null);
  }, [selectedMyId, selectedMyPhoto]);

  const activeGrantsCount = myPhotos.filter(p => p.grant?.active).length;

  const openPartnerPhoto = async (photo: PrivatePhoto) => {
    setProblem("");
    if (!photo.view_once) {
      setViewedId(photo.id);
      return;
    }
    if (consumingId) return;
    setConsumingId(photo.id);
    try {
      const consumed = await consumeViewOncePhoto(matchId, photo.id);
      setEphemeralView({
        photoId: consumed.photo_id,
        dataUri: `data:${consumed.content_type};base64,${consumed.data_base64}`,
      });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "This view-once photo is no longer available.");
      await reload();
    } finally {
      setConsumingId(null);
    }
  };

  const closeViewer = () => {
    const wasEphemeral = ephemeralView !== null;
    setViewedId(null);
    setEphemeralView(null);
    if (wasEphemeral) void reload();
  };

  const changeAlbumSharing = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    try {
      await setSharing(matchId, on);
      setConfirmingAll(false);
      await reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleShareSelected = async () => {
    if (!selectedMyPhoto || busy) return;
    setBusy(true);
    setProblem("");
    try {
      await shareSinglePhoto(matchId, selectedMyPhoto.id, { viewOnce, expiresInHours });
      await reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not share this photo.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSelected = async () => {
    if (!selectedMyPhoto || busy) return;
    setBusy(true);
    setProblem("");
    try {
      await revokeSinglePhoto(matchId, selectedMyPhoto.id);
      await reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not revoke photo access.");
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
  const activeViewerUri = reportId ? null : ephemeralView?.dataUri ?? viewed?.url ?? null;
  const activeReportTarget = ephemeralView?.photoId ?? viewedId;
  const viewerBanner = ephemeralView
    ? "View-once photo · Disappears as soon as you close it"
    : viewed?.expires_at
      ? `Expiring private photo · ${formatExpiryRemaining(viewed.expires_at) ?? ""}`
      : null;

  return (
    <View style={styles.section}>
      {/* Partner's shared private photos */}
      <Text accessibilityRole="header" style={styles.heading}>{name}’s private photos</Text>
      {data.photos.length ? (
        <View style={styles.grid}>
          {data.photos.map((photo, index) => {
            const expiryLabel = formatExpiryRemaining(photo.expires_at);
            const isConsuming = consumingId === photo.id;
            return (
              <Pressable
                key={photo.id}
                accessibilityRole="button"
                accessibilityLabel={
                  photo.view_once
                    ? `Open view-once private photo ${index + 1} from ${name}`
                    : `View private photo ${index + 1} from ${name}`
                }
                disabled={isConsuming}
                onPress={() => void openPartnerPhoto(photo)}
                style={[styles.tile, photo.view_once && styles.viewOnceTile]}
              >
                {photo.view_once ? (
                  <View style={styles.viewOnceCover}>
                    {isConsuming ? (
                      <ActivityIndicator color="#C7B8FF" />
                    ) : (
                      <>
                        <EyeOff size={22} color="#C7B8FF" />
                        <Text style={styles.viewOnceLabel}>View once</Text>
                        <Text style={styles.viewOnceSub}>Tap to reveal</Text>
                      </>
                    )}
                  </View>
                ) : (
                  <BlurredPrivateImage size="tile" uri={photo.url} style={StyleSheet.absoluteFill} contentFit="cover" />
                )}
                {expiryLabel && (
                  <View style={styles.badge}>
                    <Clock size={10} color="#FFFFFF" />
                    <Text style={styles.badgeText}>{expiryLabel}</Text>
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
      ) : <Text style={styles.muted}>{name} hasn’t shared private photos.</Text>}

      {/* Owner's sharing controls (per-photo + view-once + expiry + whole-album option) */}
      <Text accessibilityRole="header" style={styles.heading}>Your private photos ({count})</Text>
      {count === 0 ? (
        <PhotoButton label="Add private photos" onPress={() => { onLeave(); router.push("/profile/edit-profile"); }} />
      ) : (
        <>
          <Text style={styles.muted}>
            {data.sharing
              ? `${name} can see your entire private album.`
              : activeGrantsCount > 0
                ? `Sharing ${activeGrantsCount} selected ${activeGrantsCount === 1 ? "photo" : "photos"} with ${name}. Tap any photo below to adjust or revoke.`
                : `Select a single photo below to share with ${name} (with optional view-once or expiry), or share your whole album.`}
          </Text>

          {/* Selectable owner photo tiles */}
          {myPhotos.length > 0 && !data.sharing && (
            <View style={styles.grid}>
              {myPhotos.map((photo, index) => {
                const selected = selectedMyId === photo.id;
                const grant = photo.grant;
                const expiryText = grant?.active ? formatExpiryRemaining(grant.expires_at) : null;
                let pill = "";
                if (grant?.consumed) pill = "Viewed";
                else if (grant?.expired) pill = "Expired";
                else if (grant?.active && grant.view_once) pill = "View once";
                else if (grant?.active && expiryText) pill = expiryText;
                else if (grant?.active) pill = "Shared";

                return (
                  <Pressable
                    key={photo.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Select your private photo ${index + 1}${pill ? `, ${pill}` : ""}`}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      setSelectedMyId(selected ? null : photo.id);
                      if (!selected && grant?.active) {
                        setViewOnce(grant.view_once);
                        setExpiresInHours(null);
                      }
                    }}
                    style={[styles.tile, selected && styles.selectedTile]}
                  >
                    <BlurredPrivateImage size="tile" uri={photo.url} style={StyleSheet.absoluteFill} contentFit="cover" />
                    {selected && (
                      <View style={styles.checkCorner}>
                        <Check size={14} color="#FFFFFF" />
                      </View>
                    )}
                    {pill ? (
                      <View style={[styles.badge, grant?.active ? styles.badgeActive : styles.badgeMuted]}>
                        <Text style={styles.badgeText}>{pill}</Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}

          {/* Selected photo sharing panel */}
          {selectedMyPhoto && !data.sharing && (
            <View style={styles.controlCard}>
              <Text style={styles.cardTitle}>Share selected photo with {name}</Text>

              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: viewOnce }}
                onPress={() => setViewOnce(v => !v)}
                style={[styles.toggleRow, viewOnce && styles.toggleRowActive]}
              >
                <Lock size={16} color={viewOnce ? "#FFFFFF" : "#B9AECE"} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.toggleTitle}>View once</Text>
                  <Text style={styles.toggleDesc}>Disappears immediately after {name} opens it once</Text>
                </View>
                <Text style={styles.toggleState}>{viewOnce ? "ON" : "OFF"}</Text>
              </Pressable>

              <View style={styles.pillRow}>
                {EXPIRY_OPTIONS.map((opt) => {
                  const active = expiresInHours === opt.value;
                  return (
                    <Pressable
                      key={opt.label}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => setExpiresInHours(opt.value)}
                      style={[styles.pill, active && styles.pillActive]}
                    >
                      <Text style={[styles.pillText, active && styles.pillTextActive]}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.disclaimer}>
                You can revoke access anytime, though {name} could still take a screenshot while viewing.
              </Text>

              <PhotoButton
                label={
                  busy
                    ? "Updating…"
                    : selectedMyPhoto.grant?.active
                      ? "Update photo share"
                      : viewOnce
                        ? "Share as View Once"
                        : "Share this photo"
                }
                tone="primary"
                disabled={busy}
                onPress={() => void handleShareSelected()}
              />
              {selectedMyPhoto.grant?.active && (
                <PhotoButton
                  label={busy ? "Revoking…" : "Revoke this photo"}
                  tone="danger"
                  disabled={busy}
                  onPress={() => void handleRevokeSelected()}
                />
              )}
            </View>
          )}

          {/* Whole-album shortcut & stop-all */}
          {data.sharing ? (
            <PhotoButton label={busy ? "Stopping…" : "Stop sharing all photos"} disabled={busy} onPress={() => void changeAlbumSharing(false)} />
          ) : (
            <>
              {activeGrantsCount > 0 && (
                <PhotoButton label={busy ? "Stopping…" : "Revoke all shared photos"} disabled={busy} onPress={() => void changeAlbumSharing(false)} />
              )}
              {confirmingAll ? (
                <>
                  <Text style={styles.muted}>
                    {name} will see {count === 1 ? "your photo" : `all ${count} photos`} and any you add later. You can stop sharing at any time, but {name} could take a screenshot.
                  </Text>
                  <PhotoButton label={busy ? "Sharing…" : "Confirm share whole album"} tone="primary" disabled={busy} onPress={() => void changeAlbumSharing(true)} />
                  <PhotoButton label="Cancel" disabled={busy} onPress={() => setConfirmingAll(false)} />
                </>
              ) : (
                <PhotoButton label={`Share whole album (${count}) with ${name}`} onPress={() => setConfirmingAll(true)} />
              )}
            </>
          )}
        </>
      )}

      {!!problem && <Text accessibilityRole="alert" style={styles.error}>{problem}</Text>}

      <PrivatePhotoViewer
        uri={activeViewerUri}
        label={`Private photo from ${name}`}
        banner={viewerBanner}
        onClose={closeViewer}
      >
        <PhotoButton label="Report photo" onPress={() => setReportId(activeReportTarget)} />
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
  muted: { color: "#B9AECE", fontSize: 14, lineHeight: 20, fontFamily: "Inter_400Regular" },
  error: { color: "#FF9BB9", fontSize: 14, fontFamily: "Inter_400Regular" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { width: 96, height: 128, borderRadius: 14, overflow: "hidden", backgroundColor: "#1B1035", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  selectedTile: { borderWidth: 2.5, borderColor: "#7C5CFF" },
  viewOnceTile: { borderColor: "#7C5CFF", borderWidth: 1.5, backgroundColor: "#241645" },
  viewOnceCover: { flex: 1, alignItems: "center", justifyContent: "center", padding: 8, gap: 4 },
  viewOnceLabel: { color: "#FFFFFF", fontSize: 12, fontFamily: "Inter_600SemiBold", textAlign: "center" },
  viewOnceSub: { color: "#B9AECE", fontSize: 10, fontFamily: "Inter_400Regular", textAlign: "center" },
  checkCorner: { position: "absolute", top: 6, right: 6, width: 22, height: 22, borderRadius: 11, backgroundColor: "#7C5CFF", alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", left: 5, right: 5, bottom: 5, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3, backgroundColor: "rgba(14,7,32,0.84)", borderRadius: 8, paddingVertical: 3, paddingHorizontal: 5 },
  badgeActive: { backgroundColor: "rgba(124,92,255,0.9)" },
  badgeMuted: { backgroundColor: "rgba(70,58,92,0.88)" },
  badgeText: { color: "#FFFFFF", fontSize: 10, fontFamily: "Inter_600SemiBold" },
  controlCard: { backgroundColor: "#1B1035", borderRadius: 16, padding: 14, gap: 10, borderWidth: 1, borderColor: "rgba(124,92,255,0.35)" },
  cardTitle: { color: "#FFFFFF", fontSize: 15, fontFamily: "SpaceGrotesk_600SemiBold" },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 12, backgroundColor: "#120A26", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  toggleRowActive: { borderColor: "#7C5CFF", backgroundColor: "rgba(124,92,255,0.2)" },
  toggleTitle: { color: "#FFFFFF", fontSize: 14, fontFamily: "Inter_600SemiBold" },
  toggleDesc: { color: "#B9AECE", fontSize: 12, fontFamily: "Inter_400Regular" },
  toggleState: { color: "#C7B8FF", fontSize: 12, fontFamily: "Inter_700Bold" },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: { paddingVertical: 6, paddingHorizontal: 11, borderRadius: 10, backgroundColor: "#120A26", borderWidth: 1, borderColor: "rgba(255,255,255,0.12)" },
  pillActive: { backgroundColor: "#7C5CFF", borderColor: "#7C5CFF" },
  pillText: { color: "#B9AECE", fontSize: 12, fontFamily: "Inter_600SemiBold" },
  pillTextActive: { color: "#FFFFFF" },
  disclaimer: { color: "#9C90B8", fontSize: 12, lineHeight: 17, fontFamily: "Inter_400Regular" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "center", alignItems: "center", padding: 16 },
  sheet: { width: "100%", maxWidth: 480, maxHeight: "90%", borderRadius: 20, backgroundColor: "#1B1035", overflow: "hidden" },
});
