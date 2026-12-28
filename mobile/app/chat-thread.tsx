import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  Pressable,
  FlatList,
  ActivityIndicator,
  Image,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Modal,
  StyleSheet,
  StatusBar,
  type TextInputKeyPressEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams, useFocusEffect } from "expo-router";
import {
  ArrowLeft,
  Shield,
  Phone,
  Video,
  Plus,
  Mic,
  Send,
  Image as ImageIcon,
  X,
} from "lucide-react-native";
import { useAppStore, Message } from "@/lib/store";
import { FEATURES } from "@/lib/features";
import Animated, { FadeInUp } from "react-native-reanimated";
import { Image as MediaImage } from "expo-image";
import { pickProfileImage, PickedImage } from "@/lib/imagePicker";
import { isMediaActive, uploadChatPhoto } from "@/lib/media";
import { useChatBlock, useReadMessage } from "@/lib/e2ee/hooks";
import { isVerified, useEncryption } from "@/lib/e2ee";
import { MessagePhoto } from "@/components/MessagePhoto";
import { ChatBlockNotice } from "@/components/EncryptionNotice";
import { Icebreakers } from "@/components/Icebreakers";
import { SafetyNumber } from "@/components/SafetyNumber";
import { SafetyActions } from "@/components/SafetyActions";
import { useMatchPhotos, usePrivatePhotosEnabled } from "@/lib/privatePhotos";
import { ProfileDetailsModal } from "@/components/ProfileDetailsModal";
import { resolveMediaUrl } from "@/lib/config";
import type { Profile } from "@/lib/types";

const MAX_MESSAGE_LENGTH = 2000;

// Confirmed messages in server order, then not-yet-confirmed ones in send order
function orderThread(list: Message[]): Message[] {
  const confirmed = list
    .filter((m) => typeof m.id === "number")
    .sort((a, b) => (a.id as number) - (b.id as number));
  const local = list
    .filter((m) => typeof m.id !== "number")
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  return [...confirmed, ...local];
}

export default function ChatThreadScreen() {
  const { matchId } = useLocalSearchParams<{ matchId: string }>();
  const matches = useAppStore((s) => s.matches);
  const allMessages = useAppStore((s) => s.messages);
  const user = useAppStore((s) => s.user);
  const isDemo = useAppStore((s) => s.isDemo);
  const thread = useAppStore((s) => (matchId ? s.threads[matchId] : undefined));
  const { sendMessage, retryMessage, loadThread, loadOlderMessages, markThreadRead, setActiveThread } =
    useAppStore.getState();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [showAttachmentSheet, setShowAttachmentSheet] = useState(false);
  const [pickedPhoto, setPickedPhoto] = useState<PickedImage | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [viewedPhoto, setViewedPhoto] = useState<Message | null>(null);
  const [safetyMenu, setSafetyMenu] = useState<{ messageId?: number } | null>(null);
  const unavailable = useAppStore(s => !!matchId && s.closedMatches.includes(matchId));
  const [viewedProfile, setViewedProfile] = useState<Profile | null>(null);
  const [showSafetyNumber, setShowSafetyNumber] = useState(false);
  const [sendError, setSendError] = useState("");
  useEffect(() => { if (viewedPhoto && !isMediaActive(viewedPhoto)) setViewedPhoto(null); }, [viewedPhoto, allMessages]);
  const listRef = useRef<FlatList<Message>>(null);

  // Inverted list: offset 0 is the newest message
  const scrollToNewest = () => listRef.current?.scrollToOffset({ offset: 0, animated: true });

  const match = matches.find((m) => m.id === matchId);
  const otherUser = match?.other_user;
  const readMessage = useReadMessage();
  const chatBlock = useChatBlock(otherUser);
  const verified = useEncryption(s => !!otherUser && isVerified(s, otherUser.id)) && chatBlock !== "changed";
  const elena = otherUser?.id.endsWith("-elena") && otherUser.id.startsWith("demo-") ? otherUser : null;
  const privatePhotos = usePrivatePhotosEnabled();
  const photosMatchId = privatePhotos && otherUser && !unavailable ? matchId : undefined;
  const { data: sharedPhotos } = useMatchPhotos(photosMatchId);
  const canOpenProfile = !!elena || !!photosMatchId;
  const otherLastRead = match?.other_last_read_message_id ?? 0;

  const messagesList = useMemo(
    () => orderThread(allMessages.filter((m) => m.match_id === matchId)),
    [allMessages, matchId]
  );
  // Inverted list: newest message renders at the bottom, older pages load at the top
  const invertedData = useMemo(() => [...messagesList].reverse(), [messagesList]);

  // My newest confirmed message: the one that shows "Sent" / "Seen"
  const myLatestConfirmedId = useMemo(() => {
    for (let i = messagesList.length - 1; i >= 0; i--) {
      const m = messagesList[i];
      if (m.sender_id === user?.id && typeof m.id === "number") return m.id;
    }
    return null;
  }, [messagesList, user?.id]);

  // While this screen is focused it is the "active thread": incoming messages
  // here don't count as unread, and we tell the other person we've seen them.
  useFocusEffect(
    useCallback(() => {
      if (!matchId) return;
      setActiveThread(matchId);
      loadThread(matchId);
      return () => setActiveThread(null);
    }, [matchId, loadThread, setActiveThread])
  );

  const newestFromOther = messagesList.length ? messagesList[messagesList.length - 1].id : null;
  useEffect(() => {
    if (matchId) markThreadRead(matchId);
  }, [matchId, newestFromOther, markThreadRead]);

  const handleGoBack = () => {
    try {
      router.back();
    } catch {
      router.replace("/(tabs)/chat");
    }
  };

  const handleSend = async () => {
    if (!text.trim() || !matchId) return;
    const bodyText = text.trim();
    setText("");
    setSendError("");
    const sending = sendMessage(matchId, bodyText, "text");
    scrollToNewest();
    try {
      await sending;
    } catch (error) {
      // Nothing was sent: give the text back
      setText(current => current || bodyText);
      setSendError(error instanceof Error ? error.message : "Your message was not sent. Please try again.");
    }
  };

  // Computers: Enter sends and Shift+Enter adds a line. Touch keyboards have no Shift+Enter, so there
  // (native apps and phone browsers) Enter keeps adding a line.
  const handleKeyPress = (event: TextInputKeyPressEvent) => {
    if (Platform.OS !== "web") return;
    const key = event.nativeEvent as unknown as KeyboardEvent;
    // While an input method (Sinhala, Japanese...) is composing, Enter only confirms the word.
    if (key.key !== "Enter" || key.shiftKey || key.isComposing || key.keyCode === 229) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    event.preventDefault();
    void handleSend();
  };

  // Only photo attachments exist. Nothing else may be offered or sent as a placeholder message.
  const handleAttachmentOption = async (type: string) => {
    if (type !== "Gallery" && type !== "Camera") return;
    try {
      const photo = await pickProfileImage(type === "Camera");
      if (photo) { setPickedPhoto(photo); setShowAttachmentSheet(false); }
    } catch (error) { Alert.alert("Could not select photo", error instanceof Error ? error.message : "Try another photo."); }
  };

  const sendPhoto = async () => {
    if (!pickedPhoto || !matchId || uploadingPhoto) return;
    setUploadingPhoto(true);
    try {
      const photo = isDemo ? { content: `data:${pickedPhoto.mimeType};base64,${pickedPhoto.base64}`, expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString() }
        : await uploadChatPhoto(pickedPhoto.uri, pickedPhoto.mimeType, matchId);
      await sendMessage(matchId, photo.content, "image", photo);
      setPickedPhoto(null);
      scrollToNewest();
    } catch (error) { Alert.alert("Photo not sent", error instanceof Error ? error.message : "Please try again."); }
    finally { setUploadingPhoto(false); }
  };

  const statusLabel = (msg: Message): string | null => {
    if (msg.sender_id !== user?.id) return null;
    if (msg.status === "sending") return "Sending…";
    if (msg.status === "failed") return "Not sent · Tap to retry";
    if (msg.id !== myLatestConfirmedId) return null;
    return typeof msg.id === "number" && msg.id <= otherLastRead ? "Seen" : "Sent";
  };

  const renderBubble = ({ item: msg }: { item: Message }) => {
    const isMe = msg.sender_id === user?.id;
    const failed = msg.status === "failed";
    const status = statusLabel(msg);
    const content = readMessage(msg, otherUser);
    const reportable = !isDemo && !isMe && typeof msg.id === "number";
    const time = new Date(msg.created_at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    return (
      <Animated.View
        entering={FadeInUp.duration(180)}
        style={[styles.bubbleRow, isMe ? styles.bubbleRowMe : styles.bubbleRowThem]}
      >
        <Pressable
          disabled={msg.kind !== "image" && !reportable && (!failed || !msg.client_id)}
          onLongPress={reportable ? () => setSafetyMenu({ messageId: Number(msg.id) }) : undefined}
          accessibilityActions={reportable ? [{ name: "report", label: "Report message" }] : undefined}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === "report") setSafetyMenu({ messageId: Number(msg.id) }); }}
          onPress={() => failed && msg.client_id ? retryMessage(msg.client_id) : msg.kind === "image" && setViewedPhoto(msg)}
          accessibilityRole={failed || msg.kind === "image" ? "button" : undefined}
          accessibilityLabel={failed ? "Message not sent. Tap to retry." : msg.kind === "image" ? "View shared photo" : undefined}
          style={[
            styles.bubble,
            isMe ? styles.bubbleMe : styles.bubbleThem,
            msg.status === "sending" && styles.bubbleSending,
            failed && styles.bubbleFailed,
          ]}
        >
          {msg.kind === "image" ? <>
            <MessagePhoto message={msg} content={content} style={{ width: 210, height: 260, borderRadius: 12 }} contentFit="cover" accessibilityLabel="Shared photo" />
            <Text style={[styles.bubbleTime, { marginTop: 8 }]}>Photo · Deletes after 12 hours</Text>
          </> : <Text style={[styles.bubbleText, content === null && styles.bubbleLocked]}>{content ?? (chatBlock === "changed" ? "Locked until you accept the new key." : "This message can’t be opened on this device.")}</Text>}
          <Text style={[styles.bubbleTime, failed && styles.bubbleTimeFailed]}>
            {[time, !isDemo && !msg.encrypted && "Not encrypted", status].filter(Boolean).join(" · ")}
          </Text>
        </Pressable>
      </Animated.View>
    );
  };

  const isEmpty = messagesList.length === 0;
  const loadingFirstPage = !thread?.loaded && thread?.loading;

  const attachmentOptions = [
    {
      label: "Camera",
      icon: Video,
      bg: "rgba(239, 68, 68, 0.1)",
      border: "rgba(239, 68, 68, 0.2)",
      color: "#EF4444",
    },
    {
      label: "Gallery",
      icon: ImageIcon,
      bg: "rgba(16, 185, 129, 0.1)",
      border: "rgba(16, 185, 129, 0.2)",
      color: "#10B981",
    },
  ];

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top || StatusBar.currentHeight || 0 }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.flex1}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Pressable
              onPress={handleGoBack}
              hitSlop={{ top: 20, bottom: 20, left: 20, right: 20 }}
              style={({ pressed }) => [
                styles.backBtn,
                pressed && { opacity: 0.5, transform: [{ scale: 0.92 }] },
              ]}
            >
              <ArrowLeft size={22} color="#FFFFFF" strokeWidth={2.5} />
            </Pressable>

            <View style={styles.avatarRow}>
              <Pressable
                style={styles.avatarWrap}
                disabled={!canOpenProfile}
                accessibilityRole={canOpenProfile ? "button" : undefined}
                accessibilityLabel={elena ? "View Elena's profile photos" : canOpenProfile ? `View ${otherUser?.name}'s profile` : undefined}
                onPress={() => {
                  if (!elena) {
                    if (otherUser) setViewedProfile(otherUser);
                    return;
                  }
                  setViewedProfile({
                    ...elena,
                    photos: [...elena.photos, resolveMediaUrl("/public/profile-galleries/elena-full-length.png")],
                  });
                }}
              >
                {otherUser?.photos[0] ? (
                  <Image
                    source={{ uri: otherUser.photos[0] }}
                    style={styles.avatar}
                  />
                ) : (
                  <Text style={styles.avatarPlaceholderText}>U</Text>
                )}
                {otherUser?.is_online && <View style={styles.onlineDot} />}
              </Pressable>
              <View>
                <Text style={styles.headerName}>
                  {otherUser?.name || "Match"}
                </Text>
                <Text style={styles.headerStatus}>
                  {otherUser?.is_online ? "Active Now" : "Offline"}{verified ? " · Verified" : ""}
                </Text>
              </View>
            </View>
          </View>

          {user?.is_demo && (
            <Pressable accessibilityRole="button" onPress={() => router.push("/live-demo")} style={{ padding: 10 }}>
              <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Demo room</Text>
            </Pressable>
          )}
          {!isDemo && matchId && (otherUser || unavailable) && (
            <Pressable accessibilityRole="button" accessibilityLabel="Safety options" onPress={() => setSafetyMenu({})} style={styles.iconBtn}>
              <Shield size={21} color="#FFFFFF" />
            </Pressable>
          )}
          {FEATURES.calls && <View style={styles.headerActions}>
            <Pressable
              onPress={() => router.push("/call/audio")}
              style={({ pressed }) => [
                styles.iconBtn,
                pressed && { backgroundColor: "rgba(255,255,255,0.1)" },
              ]}
            >
              <Phone size={18} color="#FFFFFF" />
            </Pressable>
            <Pressable
              onPress={() => router.push("/call/video")}
              style={({ pressed }) => [
                styles.iconBtn,
                pressed && { backgroundColor: "rgba(255,255,255,0.1)" },
              ]}
            >
              <Video size={18} color="#FFFFFF" />
            </Pressable>
          </View>}
        </View>

        {!!sharedPhotos?.photos.length && otherUser && (
          <Pressable accessibilityRole="button" onPress={() => setViewedProfile(otherUser)} style={styles.privateLine}>
            <Text style={styles.privateLineText}>{otherUser.name} shared private photos. <Text style={styles.privateLineLink}>View</Text></Text>
          </Pressable>
        )}

        {/* Messages: inverted so the newest sits at the bottom and older pages load on scroll up */}
        {unavailable ? (
          <View style={styles.emptyWrap}><Text style={styles.emptyText}>This conversation is unavailable.</Text></View>
        ) : isEmpty ? (
          <View style={styles.emptyWrap}>
            {loadingFirstPage ? (
              <ActivityIndicator color="#7C5CFF" />
            ) : (
              <Text style={styles.emptyText}>
                You matched with {otherUser?.name}! Send the first message to
                kick off the connection.
              </Text>
            )}
          </View>
        ) : (
          <FlatList
            ref={listRef}
            inverted
            data={invertedData}
            keyExtractor={(m) => String(m.client_id ?? m.id)}
            renderItem={renderBubble}
            style={styles.messageScroll}
            contentContainerStyle={styles.messageScrollContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onEndReached={() => matchId && loadOlderMessages(matchId)}
            onEndReachedThreshold={0.3}
            initialNumToRender={20}
            windowSize={11}
            ListFooterComponent={
              thread?.loading && thread?.loaded ? (
                <ActivityIndicator color="#7C5CFF" style={{ marginVertical: 12 }} />
              ) : thread?.hasMore === false || !thread ? (
                <View style={styles.dateLabelWrap}>
                  <View style={styles.dateLabelInner}>
                    <Text style={styles.dateLabelText}>Start of your conversation{isDemo ? "" : " · New messages are end-to-end encrypted"}</Text>
                  </View>
                </View>
              ) : null
            }
          />
        )}

        {/* Input Bar */}
        {matchId && otherUser && !unavailable && !chatBlock && thread?.loaded && messagesList.length === 0 && (
          <Icebreakers key={matchId} matchId={matchId} text={text} onPick={setText} />
        )}
        {!unavailable && !!sendError && <Text accessibilityRole="alert" style={styles.sendError}>{sendError}</Text>}
        {!unavailable && otherUser && chatBlock && (
          <View style={styles.blockNotice}><ChatBlockNotice block={chatBlock} partner={otherUser} onCompare={() => setShowSafetyNumber(true)} /></View>
        )}
        {!unavailable && !chatBlock && <View style={styles.inputBar}>
          <Pressable
            onPress={() => setShowAttachmentSheet(true)}
            accessibilityRole="button"
            accessibilityLabel="Add attachment"
            style={({ pressed }) => [
              styles.plusBtn,
              pressed && { backgroundColor: "rgba(255,255,255,0.1)" },
            ]}
          >
            <Plus size={20} color="#7C5CFF" />
          </Pressable>

          <View style={styles.inputWrap}>
            <TextInput
              placeholder="Type your message..."
              placeholderTextColor="#9A8FB8"
              value={text}
              onChangeText={setText}
              onKeyPress={handleKeyPress}
              style={styles.input}
              maxLength={MAX_MESSAGE_LENGTH}
              multiline
            />
            {FEATURES.voiceMessages && (
              <Pressable accessibilityRole="button" accessibilityLabel="Record a voice message">
                <Mic size={18} color="#9A8FB8" />
              </Pressable>
            )}
          </View>

          <Pressable
            onPress={handleSend}
            disabled={!text.trim()}
            style={[
              styles.sendBtn,
              text.trim() ? styles.sendBtnActive : styles.sendBtnInactive,
            ]}
          >
            <Send
              size={16}
              color="#FFFFFF"
              fill={text.trim() ? "#FFFFFF" : "none"}
            />
          </Pressable>
        </View>}

        <Modal visible={!!safetyMenu} transparent animationType="fade" onRequestClose={() => setSafetyMenu(null)}>
          <View style={safetyStyles.backdrop}>
            <View style={safetyStyles.sheet} accessibilityViewIsModal>
              {safetyMenu && <SafetyActions userId={otherUser?.id} matchId={matchId} name={otherUser?.name}
                messageId={safetyMenu.messageId} closed={unavailable}
                onSafetyNumber={() => { setSafetyMenu(null); setShowSafetyNumber(true); }} onClose={() => setSafetyMenu(null)}
                onConnectionEnded={() => { setSafetyMenu(null); setViewedPhoto(null); setPickedPhoto(null); }} />}
            </View>
          </View>
        </Modal>
        <Modal visible={showSafetyNumber && !!otherUser} transparent animationType="fade" onRequestClose={() => setShowSafetyNumber(false)}>
          <View style={safetyStyles.backdrop}>
            <View style={safetyStyles.sheet} accessibilityViewIsModal>
              {otherUser && <SafetyNumber partner={otherUser} onClose={() => setShowSafetyNumber(false)} />}
            </View>
          </View>
        </Modal>
        <ProfileDetailsModal profile={unavailable ? null : viewedProfile} onClose={() => setViewedProfile(null)} matchId={photosMatchId} />
        <Modal visible={!unavailable && pickedPhoto !== null} transparent animationType="fade" onRequestClose={() => !uploadingPhoto && setPickedPhoto(null)}>
          <View style={[styles.modalOverlay, { padding: 24 }]}>
            <View style={{ width: "100%", maxWidth: 480, borderRadius: 20, backgroundColor: "#1B1035", padding: 20 }}>
              <Text style={{ color: "#FFFFFF", fontSize: 20, fontFamily: "SpaceGrotesk_600SemiBold", marginBottom: 16 }}>Send a photo</Text>
              {pickedPhoto && <MediaImage source={{ uri: pickedPhoto.uri }} style={{ width: "100%", height: 300 }} contentFit="contain" />}
              <Text style={{ color: "#B9AECE", fontSize: 14, lineHeight: 22, marginVertical: 16 }}>This photo will automatically delete after 12 hours.</Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Pressable accessibilityRole="button" disabled={uploadingPhoto} onPress={() => setPickedPhoto(null)} style={{ padding: 14, flex: 1, alignItems: "center" }}><Text style={{ color: "#FFFFFF" }}>Cancel</Text></Pressable>
                <Pressable accessibilityRole="button" disabled={uploadingPhoto} onPress={sendPhoto} style={{ padding: 14, flex: 1, alignItems: "center", backgroundColor: "#7C5CFF", borderRadius: 12 }}>{uploadingPhoto ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Send photo</Text>}</Pressable>
              </View>
            </View>
          </View>
        </Modal>
        <Modal visible={!unavailable && viewedPhoto !== null} transparent animationType="fade" onRequestClose={() => setViewedPhoto(null)}>
          <View style={{ flex: 1, backgroundColor: "#07030F", paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close photo" onPress={() => setViewedPhoto(null)} style={{ alignSelf: "flex-end", padding: 16 }}><X color="#FFFFFF" size={24} /></Pressable>
            {viewedPhoto && <MessagePhoto message={viewedPhoto} content={readMessage(viewedPhoto, otherUser)} style={{ flex: 1 }} contentFit="contain" />}
          </View>
        </Modal>
        {/* Attachment Modal */}
        <Modal
          visible={!unavailable && showAttachmentSheet}
          animationType="fade"
          transparent={true}
          onRequestClose={() => setShowAttachmentSheet(false)}
        >
          <Pressable
            onPress={() => setShowAttachmentSheet(false)}
            style={styles.modalOverlay}
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={styles.modalSheet}
            >
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Share Attachment</Text>
                <Pressable
                  onPress={() => setShowAttachmentSheet(false)}
                  style={styles.modalCloseBtn}
                >
                  <X size={16} color="#FFFFFF" />
                </Pressable>
              </View>

              <View style={styles.attachmentGrid}>
                {attachmentOptions.map((item) => (
                  <Pressable
                    key={item.label}
                    onPress={() => handleAttachmentOption(item.label)}
                    style={({ pressed }) => [
                      styles.attachmentItem,
                      pressed && { opacity: 0.7 },
                    ]}
                  >
                    <View
                      style={[
                        styles.attachmentIcon,
                        {
                          backgroundColor: item.bg,
                          borderColor: item.border,
                          borderWidth: 1,
                        },
                      ]}
                    >
                      <item.icon size={22} color={item.color} />
                    </View>
                    <Text style={styles.attachmentLabel}>{item.label}</Text>
                  </Pressable>
                ))}
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#0E0720",
  },
  flex1: { flex: 1 },

  // Header
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "rgba(26, 15, 61, 0.4)",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255, 255, 255, 0.05)",
  },
  headerLeft: { flexDirection: "row", alignItems: "center", flex: 1 },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  avatarRow: { flexDirection: "row", alignItems: "center" },
  avatarWrap: {
    position: "relative",
    width: 40,
    height: 40,
    borderRadius: 20,
    marginRight: 12,
    backgroundColor: "#1B1035",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    overflow: "hidden",
  },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  avatarPlaceholderText: { color: "#FFFFFF", fontFamily: "Inter_400Regular" },
  onlineDot: {
    position: "absolute",
    bottom: 0,
    right: 0,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: "#22C55E",
    borderWidth: 2,
    borderColor: "#0E0720",
  },
  headerName: {
    color: "#FFFFFF",
    fontFamily: "Inter_700Bold",
    fontSize: 15,
    fontWeight: "bold",
  },
  headerStatus: {
    color: "#9A8FB8",
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: "#1B1035",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },

  privateLine: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, paddingVertical: 10, backgroundColor: "#1B1035" },
  privateLineText: { color: "#FFFFFF", fontSize: 14, fontFamily: "Inter_400Regular", textAlign: "center" },
  privateLineLink: { color: "#C7B8FF", fontFamily: "Inter_600SemiBold", textDecorationLine: "underline" },

  // Messages
  messageScroll: { flex: 1, paddingHorizontal: 16 },
  messageScrollContent: { paddingVertical: 16 },
  dateLabelWrap: { alignItems: "center", marginVertical: 16 },
  dateLabelInner: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(27, 16, 53, 0.5)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  dateLabelText: {
    color: "#9A8FB8",
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 80 },
  emptyText: {
    color: "#9A8FB8",
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    paddingHorizontal: 40,
    lineHeight: 24,
  },

  // Bubble
  bubbleRow: { flexDirection: "row", marginBottom: 14 },
  bubbleRowMe: { justifyContent: "flex-end" },
  bubbleRowThem: { justifyContent: "flex-start" },
  bubble: {
    maxWidth: "75%",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 24,
  },
  bubbleMe: {
    backgroundColor: "#7C5CFF",
    borderTopRightRadius: 4,
  },
  bubbleThem: {
    backgroundColor: "#1B1035",
    borderTopLeftRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  bubbleText: {
    color: "#FFFFFF",
    fontFamily: "Inter_400Regular",
    fontSize: 15,
    lineHeight: 20,
  },
  bubbleLocked: { fontStyle: "italic", opacity: 0.8 },
  bubbleSending: { opacity: 0.7 },
  bubbleFailed: {
    backgroundColor: "rgba(255, 46, 110, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(255, 46, 110, 0.6)",
  },
  bubbleTime: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    marginTop: 4,
    textAlign: "right",
    color: "rgba(255, 255, 255, 0.65)",
  },
  bubbleTimeFailed: { color: "#FF8FB1", fontFamily: "Inter_600SemiBold" },

  // Input
  blockNotice: { paddingHorizontal: 16, paddingTop: 12 },
  sendError: { color: "#FF8FB1", fontSize: 14, lineHeight: 20, paddingHorizontal: 16, paddingTop: 8, fontFamily: "Inter_400Regular" },
  inputBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "rgba(26, 15, 61, 0.2)",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.05)",
  },
  plusBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1B1035",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  inputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1B1035",
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    marginRight: 12,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  input: {
    color: "#FFFFFF",
    fontFamily: "Inter_400Regular",
    fontSize: 15,
    flex: 1,
    padding: 0,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnActive: { backgroundColor: "#7C5CFF" },
  sendBtnInactive: {
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
    opacity: 0.5,
  },

  // Modal
  modalOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  modalSheet: {
    backgroundColor: "#0E0720",
    borderTopLeftRadius: 36,
    borderTopRightRadius: 36,
    padding: 24,
    paddingBottom: 40,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.1)",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 24,
  },
  modalTitle: {
    color: "#FFFFFF",
    fontFamily: "SpaceGrotesk_700Bold",
    fontSize: 18,
    fontWeight: "bold",
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#1B1035",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  attachmentGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-evenly",
  },
  attachmentItem: { width: "30%", alignItems: "center", marginBottom: 24 },
  attachmentIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  attachmentLabel: {
    color: "#9A8FB8",
    fontFamily: "Inter_500Medium",
    fontSize: 12,
    textAlign: "center",
  },
});

const safetyStyles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "#000B" },
  sheet: { width: "100%", maxWidth: 440, maxHeight: "92%", borderRadius: 20, backgroundColor: "#1B1035" },
});
