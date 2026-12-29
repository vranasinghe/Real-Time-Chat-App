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
  Pin,
  Reply,
  Pencil,
  Trash2,
  Search,
  MoreHorizontal,
  Sparkles,
  Languages,
} from "lucide-react-native";
import { useAppStore, Message } from "@/lib/store";
import { FEATURES, isCallingSupported } from "@/lib/features";
import { useCallStore } from "@/lib/callStore";
import Animated, { FadeInUp } from "react-native-reanimated";
import { Image as MediaImage } from "expo-image";
import { pickProfileImage, PickedImage } from "@/lib/imagePicker";
import { isMediaActive, uploadChatPhoto } from "@/lib/media";
import { useChatBlock, useReadMessage } from "@/lib/e2ee/hooks";
import { isVerified, useEncryption } from "@/lib/e2ee";
import { searchLocalMessages } from "@/lib/messageSearch";
import { MessagePhoto } from "@/components/MessagePhoto";
import { VoiceMessagePlayer } from "@/components/VoiceMessagePlayer";
import { VoiceRecorderBar } from "@/components/VoiceRecorderBar";
import { ConversationStarters } from "@/components/ConversationStarters";
import { SmartReplyModal } from "@/components/SmartReplyModal";
import { TranslateModal } from "@/components/TranslateModal";
import {
  formatAiSourceBadge,
  removeLocalTranslation,
  upsertLocalTranslation,
  type LocalTranslationEntry,
  type SmartReplyMode,
} from "@/lib/aiHelpers";
import { detectSuspiciousMessage } from "@/lib/scamCheck";
import { isVoiceRecordingSupported, uploadEncryptedVoiceNote, type RecordedVoiceClip } from "@/lib/voice";
import { ChatBlockNotice } from "@/components/EncryptionNotice";
import { SafetyNumber } from "@/components/SafetyNumber";
import { SafetyActions } from "@/components/SafetyActions";
import { useMatchPhotos, usePrivatePhotosEnabled } from "@/lib/privatePhotos";
import { ProfileDetailsModal } from "@/components/ProfileDetailsModal";
import { resolveMediaUrl } from "@/lib/config";
import type { Profile } from "@/lib/types";

const MAX_MESSAGE_LENGTH = 2000;
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const REACTION_CHOICES = ["❤️", "😂", "👍", "🔥", "😮", "😢", "🎉", "🙏"] as const;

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
  const { matchId, focusMessageId } = useLocalSearchParams<{ matchId: string; focusMessageId?: string }>();
  const matches = useAppStore((s) => s.matches);
  const allMessages = useAppStore((s) => s.messages);
  const partnerTyping = useAppStore((s) => (matchId ? !!s.typingByMatch[matchId] : false));
  const user = useAppStore((s) => s.user);
  const isDemo = useAppStore((s) => s.isDemo);
  const thread = useAppStore((s) => (matchId ? s.threads[matchId] : undefined));
  const {
    sendMessage,
    retryMessage,
    flushOutbox,
    editMessage,
    deleteMessage,
    setMessageReaction,
    removeMessageReaction,
    pinMessage,
    unpinMessage,
    emitTypingStart,
    emitTypingStop,
    loadThread,
    loadOlderMessages,
    markThreadRead,
    setActiveThread,
  } = useAppStore.getState();

  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editingMsg, setEditingMsg] = useState<Message | null>(null);
  const [actionMsg, setActionMsg] = useState<Message | null>(null);
  const [confirmDeleteMsg, setConfirmDeleteMsg] = useState<Message | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [showThreadSearch, setShowThreadSearch] = useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const [recordingVoice, setRecordingVoice] = useState(false);
  const voiceSupported = useMemo(() => FEATURES.voiceMessages && isVoiceRecordingSupported(), []);
  const [showStarters, setShowStarters] = useState(false);
  const [smartReplyState, setSmartReplyState] = useState<{ text: string; mode: SmartReplyMode } | null>(null);
  const [translateTarget, setTranslateTarget] = useState<{ messageId: string; text: string } | null>(null);
  const [localTranslations, setLocalTranslations] = useState<Record<string, LocalTranslationEntry>>({});
  const [showAttachmentSheet, setShowAttachmentSheet] = useState(false);
  const [pickedPhoto, setPickedPhoto] = useState<PickedImage | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [viewedPhoto, setViewedPhoto] = useState<Message | null>(null);
  const [safetyMenu, setSafetyMenu] = useState<{ messageId?: number } | null>(null);
  const unavailable = useAppStore((s) => !!matchId && s.closedMatches.includes(matchId));
  const [viewedProfile, setViewedProfile] = useState<Profile | null>(null);
  const [showSafetyNumber, setShowSafetyNumber] = useState(false);
  const [sendError, setSendError] = useState("");
  const listRef = useRef<FlatList<Message>>(null);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (viewedPhoto && (!isMediaActive(viewedPhoto) || viewedPhoto.deleted_at)) setViewedPhoto(null);
  }, [viewedPhoto, allMessages]);

  // Inverted list: offset 0 is the newest message
  const scrollToNewest = () => listRef.current?.scrollToOffset({ offset: 0, animated: true });

  const match = matches.find((m) => m.id === matchId);
  const otherUser = match?.other_user;
  const readMessage = useReadMessage();
  const chatBlock = useChatBlock(otherUser);
  const verified = useEncryption((s) => !!otherUser && isVerified(s, otherUser.id)) && chatBlock !== "changed";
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
  const messagesById = useMemo(() => {
    const map = new Map<number, Message>();
    for (const m of messagesList) {
      if (typeof m.id === "number") map.set(m.id, m);
    }
    return map;
  }, [messagesList]);

  // Inverted list: newest message renders at the bottom, older pages load at the top
  const invertedData = useMemo(() => [...messagesList].reverse(), [messagesList]);

  const pinnedMessage = useMemo(
    () => messagesList.find((m) => !!m.pinned_at && !m.deleted_at) ?? null,
    [messagesList]
  );

  const failedOutboxCount = useMemo(
    () => messagesList.filter((m) => m.sender_id === user?.id && m.status === "failed").length,
    [messagesList, user?.id]
  );

  const localThreadSearch = useMemo(
    () =>
      showThreadSearch && matchId
        ? searchLocalMessages(threadSearchQuery, matches, allMessages, readMessage, { matchIdFilter: matchId })
        : null,
    [showThreadSearch, matchId, threadSearchQuery, matches, allMessages, readMessage]
  );

  const jumpToMessage = useCallback(
    (targetId: number) => {
      const idx = invertedData.findIndex((m) => m.id === targetId);
      if (idx < 0) {
        setSendError("That message isn't loaded in this view yet. Scroll up to load older messages.");
        return;
      }
      setHighlightedId(targetId);
      try {
        listRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 });
      } catch {
        // Fallback when FlatList has not measured far-off items yet
      }
      setTimeout(() => {
        setHighlightedId((cur) => (cur === targetId ? null : cur));
      }, 2200);
    },
    [invertedData]
  );

  useEffect(() => {
    if (!focusMessageId) return;
    const numeric = Number(focusMessageId);
    if (Number.isInteger(numeric) && messagesById.has(numeric)) {
      jumpToMessage(numeric);
    }
  }, [focusMessageId, messagesById, jumpToMessage]);

  // My newest confirmed message: the one that shows "Sent" / "Seen"
  const myLatestConfirmedId = useMemo(() => {
    for (let i = messagesList.length - 1; i >= 0; i--) {
      const m = messagesList[i];
      if (m.sender_id === user?.id && typeof m.id === "number") return m.id;
    }
    return null;
  }, [messagesList, user?.id]);

  // While this screen is focused it is the "active thread"
  useFocusEffect(
    useCallback(() => {
      if (!matchId) return;
      setActiveThread(matchId);
      loadThread(matchId);
      return () => {
        if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
        emitTypingStop(matchId);
        setActiveThread(null);
      };
    }, [matchId, loadThread, setActiveThread, emitTypingStop])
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

  const handleTextChange = (next: string) => {
    setText(next);
    if (!matchId || unavailable || editingMsg) return;
    if (next.trim().length > 0) {
      emitTypingStart(matchId);
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = setTimeout(() => emitTypingStop(matchId), 3000);
    } else {
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      emitTypingStop(matchId);
    }
  };

  const handleSend = async () => {
    if (!text.trim() || !matchId) return;
    const bodyText = text.trim();
    setSendError("");

    if (editingMsg && typeof editingMsg.id === "number") {
      try {
        await editMessage(matchId, editingMsg.id, bodyText);
        setEditingMsg(null);
        setText("");
      } catch (error) {
        setSendError(error instanceof Error ? error.message : "Could not edit message.");
      }
      return;
    }

    const targetReplyId = typeof replyTo?.id === "number" ? replyTo.id : null;
    setText("");
    setReplyTo(null);
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    const sending = sendMessage(matchId, bodyText, "text", undefined, targetReplyId);
    scrollToNewest();
    try {
      await sending;
    } catch (error) {
      setText((current) => current || bodyText);
      setSendError(error instanceof Error ? error.message : "Your message was not sent. Please try again.");
    }
  };

  const handleKeyPress = (event: TextInputKeyPressEvent) => {
    if (Platform.OS !== "web") return;
    const key = event.nativeEvent as unknown as KeyboardEvent;
    if (key.key !== "Enter" || key.shiftKey || key.isComposing || key.keyCode === 229) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    event.preventDefault();
    void handleSend();
  };

  const handleAttachmentOption = async (type: string) => {
    if (type !== "Gallery" && type !== "Camera") return;
    try {
      const photo = await pickProfileImage(type === "Camera");
      if (photo) {
        setPickedPhoto(photo);
        setShowAttachmentSheet(false);
      }
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Could not select photo.");
    }
  };

  const sendPhoto = async () => {
    if (!pickedPhoto || !matchId || uploadingPhoto) return;
    setUploadingPhoto(true);
    setSendError("");
    try {
      const photo = isDemo
        ? {
            content: `data:${pickedPhoto.mimeType};base64,${pickedPhoto.base64}`,
            expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
          }
        : await uploadChatPhoto(pickedPhoto.uri, pickedPhoto.mimeType, matchId);
      const targetReplyId = typeof replyTo?.id === "number" ? replyTo.id : null;
      await sendMessage(matchId, photo.content, "image", photo, targetReplyId);
      setPickedPhoto(null);
      setReplyTo(null);
      scrollToNewest();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Photo not sent. Please try again.");
    } finally {
      setUploadingPhoto(false);
    }
  };

  const safePreviewText = useCallback(
    (msg: Message | undefined | null): string => {
      if (!msg) return "Original message unavailable";
      if (msg.deleted_at) return "Original message deleted";
      if (msg.kind === "image") return isMediaActive(msg) ? "Photo" : "Expired photo";
      if (msg.kind === "voice") return isMediaActive(msg) ? "Voice message" : "Expired voice message";
      const decrypted = readMessage(msg, otherUser);
      return decrypted ?? "Locked message";
    },
    [readMessage, otherUser]
  );

  const handleSendVoiceClip = async (clip: RecordedVoiceClip) => {
    if (!matchId) return;
    setSendError("");
    const targetReplyId = typeof replyTo?.id === "number" ? replyTo.id : null;
    if (isDemo) {
      await sendMessage(
        matchId,
        clip.previewUri || "",
        "voice",
        { expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), durationMs: clip.durationMs },
        targetReplyId
      );
      setReplyTo(null);
      scrollToNewest();
      return;
    }
    const uploaded = await uploadEncryptedVoiceNote(clip, matchId);
    await sendMessage(
      matchId,
      uploaded.content,
      "voice",
      { id: uploaded.id, expiresAt: uploaded.expiresAt, durationMs: uploaded.durationMs },
      targetReplyId
    );
    setReplyTo(null);
    scrollToNewest();
  };

  const canEditMsg = (msg: Message): boolean => {
    if (msg.sender_id !== user?.id || msg.deleted_at || msg.kind !== "text" || typeof msg.id !== "number") return false;
    return Date.now() - Date.parse(msg.created_at) <= EDIT_WINDOW_MS;
  };

  const handleReactionTap = async (msg: Message, emoji: string) => {
    if (!matchId || typeof msg.id !== "number" || msg.deleted_at) return;
    setActionMsg(null);
    const mine = (msg.reactions ?? []).find((r) => r.user_id === user?.id);
    try {
      if (mine?.emoji === emoji) await removeMessageReaction(matchId, msg.id);
      else await setMessageReaction(matchId, msg.id, emoji);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not update reaction.");
    }
  };

  const handlePinToggle = async (msg: Message) => {
    if (!matchId || typeof msg.id !== "number") return;
    setActionMsg(null);
    try {
      if (msg.pinned_at) await unpinMessage(matchId, msg.id);
      else await pinMessage(matchId, msg.id);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not update pinned message.");
    }
  };

  const handleDeleteConfirm = async () => {
    if (!matchId || !confirmDeleteMsg || typeof confirmDeleteMsg.id !== "number") return;
    const targetId = confirmDeleteMsg.id;
    setConfirmDeleteMsg(null);
    try {
      await deleteMessage(matchId, targetId);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not delete message.");
    }
  };

  const statusLabel = (msg: Message): string | null => {
    if (msg.sender_id !== user?.id) return null;
    if (msg.status === "pending") return "Pending";
    if (msg.status === "sending") return "Sending…";
    if (msg.status === "failed") return "Not sent · Tap to retry";
    if (msg.id !== myLatestConfirmedId) return null;
    return typeof msg.id === "number" && msg.id <= otherLastRead ? "Seen" : "Sent";
  };

  const renderBubble = ({ item: msg }: { item: Message }) => {
    const isMe = msg.sender_id === user?.id;
    const failed = msg.status === "failed";
    const status = statusLabel(msg);
    const isDeleted = !!msg.deleted_at;
    const content = isDeleted ? null : readMessage(msg, otherUser);
    const isConfirmed = typeof msg.id === "number";
    const canOpenActions = isConfirmed && !isDeleted;
    const referenced = msg.reply_to_message_id ? messagesById.get(msg.reply_to_message_id) : undefined;
    const isHighlighted = typeof msg.id === "number" && highlightedId === msg.id;

    // Group reactions by emoji
    const reactionGroups = new Map<string, { count: number; mine: boolean }>();
    for (const r of msg.reactions ?? []) {
      const cur = reactionGroups.get(r.emoji) ?? { count: 0, mine: false };
      cur.count += 1;
      if (r.user_id === user?.id) cur.mine = true;
      reactionGroups.set(r.emoji, cur);
    }

    const time = new Date(msg.created_at).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    return (
      <Animated.View
        entering={FadeInUp.duration(180)}
        style={[styles.bubbleRow, isMe ? styles.bubbleRowMe : styles.bubbleRowThem]}
      >
        <View style={[styles.bubbleColumn, isMe ? { alignItems: "flex-end" } : { alignItems: "flex-start" }]}>
          <Pressable
            disabled={isDeleted || (msg.kind !== "image" && !canOpenActions && (!failed || !msg.client_id))}
            onLongPress={canOpenActions ? () => setActionMsg(msg) : undefined}
            accessibilityActions={canOpenActions ? [{ name: "actions", label: "Message actions" }] : undefined}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === "actions" && canOpenActions) setActionMsg(msg);
            }}
            onPress={() => {
              if (failed && msg.client_id) void retryMessage(msg.client_id);
              else if (!isDeleted && msg.kind === "image") setViewedPhoto(msg);
            }}
            accessibilityRole={failed || msg.kind === "image" ? "button" : undefined}
            accessibilityLabel={
              failed
                ? "Message not sent. Tap to retry."
                : msg.kind === "image"
                  ? "View shared photo"
                  : undefined
            }
            style={[
              styles.bubble,
              isMe ? styles.bubbleMe : styles.bubbleThem,
              isDeleted && styles.bubbleDeleted,
              (msg.status === "sending" || msg.status === "pending") && styles.bubbleSending,
              failed && styles.bubbleFailed,
              isHighlighted && styles.bubbleHighlighted,
            ]}
          >
            {/* Reply reference preview */}
            {msg.reply_to_message_id && !isDeleted ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Jump to replied message"
                onPress={() => msg.reply_to_message_id && jumpToMessage(msg.reply_to_message_id)}
                style={[styles.replyQuote, isMe ? styles.replyQuoteMe : styles.replyQuoteThem]}
              >
                <Text style={styles.replyQuoteAuthor} numberOfLines={1}>
                  {referenced
                    ? referenced.sender_id === user?.id
                      ? "You"
                      : otherUser?.name || "Match"
                    : "Replied message"}
                </Text>
                <Text style={styles.replyQuoteBody} numberOfLines={1}>
                  {safePreviewText(referenced)}
                </Text>
              </Pressable>
            ) : null}

            {/* Pin indicator */}
            {msg.pinned_at && !isDeleted ? (
              <View style={styles.pinnedTag}>
                <Pin size={10} color="#E6DEFF" />
                <Text style={styles.pinnedTagText}>Pinned</Text>
              </View>
            ) : null}

            {isDeleted ? (
              <Text style={styles.deletedText}>Message deleted</Text>
            ) : msg.kind === "image" ? (
              <>
                <MessagePhoto
                  message={msg}
                  content={content}
                  style={{ width: 210, height: 260, borderRadius: 12 }}
                  contentFit="cover"
                  accessibilityLabel="Shared photo"
                />
                <Text style={[styles.bubbleTime, { marginTop: 8 }]}>Photo · Deletes after 12 hours</Text>
              </>
            ) : msg.kind === "voice" ? (
              <VoiceMessagePlayer message={msg} content={content} isMe={isMe} isDemo={isDemo} />
            ) : (
              <>
                <Text style={[styles.bubbleText, content === null && styles.bubbleLocked]}>
                  {content ??
                    (chatBlock === "changed"
                      ? "Locked until you accept the new key."
                      : "This message can’t be opened on this device.")}
                </Text>
                {!isMe && content && !isDeleted && detectSuspiciousMessage(content).suspicious ? (
                  <View style={styles.scamWarningBox}>
                    <Text style={styles.scamWarningTitle}>
                      Safety tip (checked on your device)
                    </Text>
                    <Text style={styles.scamWarningText}>
                      {detectSuspiciousMessage(content).reasons[0]}. Never share OTPs, passwords, or send money to someone you haven’t met.
                    </Text>
                    {!isDemo && typeof msg.id === "number" ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setSafetyMenu({ messageId: Number(msg.id) })}
                        style={styles.scamReportBtn}
                      >
                        <Text style={styles.scamReportBtnText}>Report message</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                {localTranslations[String(msg.id)] ? (
                  <View style={styles.translationBox}>
                    <View style={styles.translationHeader}>
                      <Text style={styles.translationLabel}>
                        Translated ({localTranslations[String(msg.id)].targetLanguage.toUpperCase()} ·{" "}
                        {formatAiSourceBadge(localTranslations[String(msg.id)].source)})
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Hide translation"
                        onPress={() =>
                          setLocalTranslations((prev) => removeLocalTranslation(prev, String(msg.id)))
                        }
                        hitSlop={8}
                      >
                        <X size={12} color="#B9AECE" />
                      </Pressable>
                    </View>
                    <Text style={styles.translationText}>
                      {localTranslations[String(msg.id)].translatedText}
                    </Text>
                    {localTranslations[String(msg.id)].notice ? (
                      <Text style={styles.translationNotice}>
                        {localTranslations[String(msg.id)].notice}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </>
            )}

            <View style={styles.bubbleFooter}>
              <Text style={[styles.bubbleTime, failed && styles.bubbleTimeFailed]}>
                {[
                  time,
                  msg.edited_at && !isDeleted && "Edited",
                  !isDemo && !msg.encrypted && !isDeleted && "Not encrypted",
                  status,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {canOpenActions ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Message options"
                  hitSlop={8}
                  onPress={() => setActionMsg(msg)}
                  style={styles.msgMenuBtn}
                >
                  <MoreHorizontal size={14} color="rgba(255,255,255,0.7)" />
                </Pressable>
              ) : null}
            </View>
          </Pressable>

          {/* Reactions row */}
          {!isDeleted && reactionGroups.size > 0 ? (
            <View style={styles.reactionsRow}>
              {[...reactionGroups.entries()].map(([emoji, info]) => (
                <Pressable
                  key={emoji}
                  accessibilityRole="button"
                  accessibilityLabel={`Reaction ${emoji}, ${info.count}`}
                  onPress={() => void handleReactionTap(msg, emoji)}
                  style={[styles.reactionChip, info.mine && styles.reactionChipMine]}
                >
                  <Text style={styles.reactionChipText}>
                    {emoji}
                    {info.count > 1 ? ` ${info.count}` : ""}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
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
                accessibilityLabel={
                  elena
                    ? "View Elena's profile photos"
                    : canOpenProfile
                      ? `View ${otherUser?.name}'s profile`
                      : undefined
                }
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
                  <Image source={{ uri: otherUser.photos[0] }} style={styles.avatar} />
                ) : (
                  <Text style={styles.avatarPlaceholderText}>U</Text>
                )}
                {otherUser?.is_online && <View style={styles.onlineDot} />}
              </Pressable>
              <View>
                <Text style={styles.headerName}>{otherUser?.name || "Match"}</Text>
                <Text style={[styles.headerStatus, partnerTyping && { color: "#C7B8FF" }]}>
                  {partnerTyping
                    ? "Typing…"
                    : `${otherUser?.is_online ? "Active Now" : "Offline"}${verified ? " · Verified" : ""}`}
                </Text>
              </View>
            </View>
          </View>

          <View style={styles.headerActions}>
            {!unavailable && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Search messages in this chat"
                onPress={() => {
                  setShowThreadSearch((v) => !v);
                  setThreadSearchQuery("");
                }}
                style={styles.iconBtn}
              >
                <Search size={18} color={showThreadSearch ? "#C7B8FF" : "#FFFFFF"} />
              </Pressable>
            )}
            {user?.is_demo && (
              <Pressable accessibilityRole="button" onPress={() => router.push("/live-demo")} style={{ padding: 8 }}>
                <Text style={{ color: "#FFFFFF", fontWeight: "600", fontSize: 12 }}>Demo</Text>
              </Pressable>
            )}
            {!isDemo && matchId && (otherUser || unavailable) && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Safety options"
                onPress={() => setSafetyMenu({})}
                style={styles.iconBtn}
              >
                <Shield size={20} color="#FFFFFF" />
              </Pressable>
            )}
            {isCallingSupported() && !unavailable && !isDemo && !user?.is_demo && matchId && (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Start audio call"
                  onPress={() => {
                    void useCallStore
                      .getState()
                      .startOutgoingCall(matchId, "audio", {
                        name: otherUser?.name || "Match",
                        avatar: otherUser?.photos?.[0] ?? null,
                      });
                    router.push("/call/audio");
                  }}
                  style={styles.iconBtn}
                >
                  <Phone size={18} color="#FFFFFF" />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Start video call"
                  onPress={() => {
                    void useCallStore
                      .getState()
                      .startOutgoingCall(matchId, "video", {
                        name: otherUser?.name || "Match",
                        avatar: otherUser?.photos?.[0] ?? null,
                      });
                    router.push("/call/video");
                  }}
                  style={styles.iconBtn}
                >
                  <Video size={18} color="#FFFFFF" />
                </Pressable>
              </>
            )}
          </View>
        </View>

        {/* Local in-thread decrypted message search */}
        {showThreadSearch && !unavailable ? (
          <View style={styles.searchBarWrap}>
            <View style={styles.searchBarRow}>
              <Search size={15} color="#9A8FB8" />
              <TextInput
                value={threadSearchQuery}
                onChangeText={setThreadSearchQuery}
                placeholder="Search downloaded messages in this chat…"
                placeholderTextColor="#9A8FB8"
                style={styles.searchInput}
                autoCapitalize="none"
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close chat search"
                onPress={() => {
                  setShowThreadSearch(false);
                  setThreadSearchQuery("");
                }}
              >
                <X size={16} color="#9A8FB8" />
              </Pressable>
            </View>
            {localThreadSearch && threadSearchQuery.trim() ? (
              <View style={styles.searchResultsWrap}>
                <Text style={styles.searchScopeText}>
                  {localThreadSearch.results.length} match(es) across {localThreadSearch.searchedMessageCount} downloaded decrypted messages
                </Text>
                {localThreadSearch.results.slice(0, 4).map((hit) => (
                  <Pressable
                    key={String(hit.messageId)}
                    onPress={() => {
                      if (typeof hit.messageId === "number") jumpToMessage(hit.messageId);
                      setShowThreadSearch(false);
                    }}
                    style={styles.searchHitRow}
                  >
                    <Text style={styles.searchHitText} numberOfLines={1}>
                      {hit.snippet}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Pinned Message Banner */}
        {pinnedMessage && !unavailable ? (
          <View style={styles.pinnedBanner}>
            <Pressable
              accessibilityRole="button"
              onPress={() => typeof pinnedMessage.id === "number" && jumpToMessage(pinnedMessage.id)}
              style={styles.pinnedBannerMain}
            >
              <Pin size={14} color="#C7B8FF" />
              <View style={{ marginLeft: 8, flex: 1 }}>
                <Text style={styles.pinnedBannerTitle}>Pinned message</Text>
                <Text style={styles.pinnedBannerPreview} numberOfLines={1}>
                  {safePreviewText(pinnedMessage)}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Unpin message"
              onPress={() => void handlePinToggle(pinnedMessage)}
              hitSlop={8}
            >
              <X size={16} color="#9A8FB8" />
            </Pressable>
          </View>
        ) : null}

        {/* Failed outbox retry banner */}
        {failedOutboxCount > 0 && !unavailable ? (
          <View style={styles.outboxBanner}>
            <Text style={styles.outboxBannerText}>
              {failedOutboxCount} message{failedOutboxCount === 1 ? "" : "s"} waiting to send.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void flushOutbox(true)}
              style={styles.outboxRetryBtn}
            >
              <Text style={styles.outboxRetryTxt}>Retry all</Text>
            </Pressable>
          </View>
        ) : null}

        {!!sharedPhotos?.photos.length && otherUser && (
          <Pressable accessibilityRole="button" onPress={() => setViewedProfile(otherUser)} style={styles.privateLine}>
            <Text style={styles.privateLineText}>
              {otherUser.name} shared private photos. <Text style={styles.privateLineLink}>View</Text>
            </Text>
          </Pressable>
        )}

        {/* Messages */}
        {unavailable ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyText}>This conversation is unavailable.</Text>
          </View>
        ) : isEmpty ? (
          <View style={styles.emptyWrap}>
            {loadingFirstPage ? (
              <ActivityIndicator color="#7C5CFF" />
            ) : (
              <>
                <Text style={styles.emptyText}>
                  You matched with {otherUser?.name}! Send the first message to kick off the connection.
                </Text>
                {FEATURES.aiAssistant && matchId && !unavailable && !chatBlock ? (
                  <View style={{ width: "100%", marginTop: 16 }}>
                    <ConversationStarters
                      matchId={matchId}
                      partnerName={otherUser?.name}
                      onPickDraft={(draft) => setText(draft)}
                    />
                  </View>
                ) : null}
              </>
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
            maxToRenderPerBatch={15}
            updateCellsBatchingPeriod={40}
            windowSize={9}
            removeClippedSubviews={Platform.OS !== "web"}
            onScrollToIndexFailed={() => {
              // Item outside initial render window; keep list stable
            }}
            ListHeaderComponent={
              partnerTyping ? (
                <View style={styles.typingPillWrap}>
                  <View style={styles.typingPill}>
                    <Text style={styles.typingPillText}>{otherUser?.name || "Match"} is typing…</Text>
                  </View>
                </View>
              ) : null
            }
            ListFooterComponent={
              thread?.loading && thread?.loaded ? (
                <ActivityIndicator color="#7C5CFF" style={{ marginVertical: 12 }} />
              ) : thread?.hasMore === false || !thread ? (
                <View style={styles.dateLabelWrap}>
                  <View style={styles.dateLabelInner}>
                    <Text style={styles.dateLabelText}>
                      Start of your conversation{isDemo ? "" : " · New messages are end-to-end encrypted"}
                    </Text>
                  </View>
                </View>
              ) : null
            }
          />
        )}

        {/* Composer context bar (Reply or Edit) */}
        {!unavailable && (replyTo || editingMsg) ? (
          <View style={styles.contextBar}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.contextBarTitle}>
                {editingMsg
                  ? "Editing message"
                  : `Replying to ${replyTo?.sender_id === user?.id ? "yourself" : otherUser?.name || "Match"}`}
              </Text>
              <Text style={styles.contextBarBody} numberOfLines={1}>
                {safePreviewText(editingMsg ?? replyTo)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              onPress={() => {
                setReplyTo(null);
                if (editingMsg) {
                  setEditingMsg(null);
                  setText("");
                }
              }}
              hitSlop={10}
            >
              <X size={18} color="#9A8FB8" />
            </Pressable>
          </View>
        ) : null}

        {/* Optional Conversation Starters panel when toggled */}
        {FEATURES.aiAssistant && showStarters && !isEmpty && matchId && !unavailable && !chatBlock ? (
          <ConversationStarters
            matchId={matchId}
            partnerName={otherUser?.name}
            onPickDraft={(draft) => {
              setText(draft);
              setShowStarters(false);
            }}
            onDismiss={() => setShowStarters(false)}
          />
        ) : null}

        {/* Input Bar */}
        {!unavailable && !!sendError && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.sendError}>
            {sendError}
          </Text>
        )}
        {!unavailable && otherUser && chatBlock && (
          <View style={styles.blockNotice}>
            <ChatBlockNotice block={chatBlock} partner={otherUser} onCompare={() => setShowSafetyNumber(true)} />
          </View>
        )}
        {!unavailable && !chatBlock && recordingVoice ? (
          <VoiceRecorderBar
            onSend={handleSendVoiceClip}
            onCancel={() => setRecordingVoice(false)}
            onError={(msg) => setSendError(msg)}
          />
        ) : !unavailable && !chatBlock && (
          <View style={styles.inputBar}>
            {!editingMsg ? (
              <Pressable
                onPress={() => setShowAttachmentSheet(true)}
                accessibilityRole="button"
                accessibilityLabel="Add attachment"
                style={({ pressed }) => [styles.plusBtn, pressed && { backgroundColor: "rgba(255,255,255,0.1)" }]}
              >
                <Plus size={20} color="#7C5CFF" />
              </Pressable>
            ) : null}

            <View style={styles.inputWrap}>
              <TextInput
                placeholder={editingMsg ? "Edit your message..." : "Type your message..."}
                placeholderTextColor="#9A8FB8"
                value={text}
                onChangeText={handleTextChange}
                onBlur={() => matchId && emitTypingStop(matchId)}
                onKeyPress={handleKeyPress}
                style={styles.input}
                maxLength={MAX_MESSAGE_LENGTH}
                multiline
              />
              {FEATURES.aiAssistant && !editingMsg ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={text.trim() ? "Rewrite draft with AI assistant" : "Show conversation starters"}
                  onPress={() => {
                    if (text.trim()) {
                      setSmartReplyState({ text: text.trim(), mode: "grammar" });
                    } else {
                      setShowStarters((prev) => !prev);
                    }
                  }}
                  hitSlop={8}
                  style={{ marginRight: voiceSupported && !text.trim() ? 10 : 0 }}
                >
                  <Sparkles size={18} color="#C7B8FF" />
                </Pressable>
              ) : null}
              {voiceSupported && !editingMsg && !text.trim() && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Record an encrypted voice message"
                  onPress={() => {
                    setSendError("");
                    setRecordingVoice(true);
                  }}
                  hitSlop={8}
                >
                  <Mic size={19} color="#C7B8FF" />
                </Pressable>
              )}
            </View>

            <Pressable
              onPress={() => void handleSend()}
              disabled={!text.trim()}
              accessibilityRole="button"
              accessibilityLabel={editingMsg ? "Save edit" : "Send message"}
              style={[styles.sendBtn, text.trim() ? styles.sendBtnActive : styles.sendBtnInactive]}
            >
              <Send size={16} color="#FFFFFF" fill={text.trim() ? "#FFFFFF" : "none"} />
            </Pressable>
          </View>
        )}

        {/* Message Actions Modal (Reactions, Reply, Pin, Edit, Delete, Report) */}
        <Modal
          visible={!!actionMsg}
          transparent
          animationType="fade"
          onRequestClose={() => setActionMsg(null)}
        >
          <Pressable style={styles.modalOverlay} onPress={() => setActionMsg(null)}>
            <Pressable style={styles.actionSheet} onPress={(e) => e.stopPropagation()}>
              {actionMsg ? (
                <>
                  <View style={styles.emojiBar}>
                    {REACTION_CHOICES.map((emoji) => {
                      const active = (actionMsg.reactions ?? []).some(
                        (r) => r.user_id === user?.id && r.emoji === emoji
                      );
                      return (
                        <Pressable
                          key={emoji}
                          accessibilityRole="button"
                          accessibilityLabel={`React with ${emoji}`}
                          onPress={() => void handleReactionTap(actionMsg, emoji)}
                          style={[styles.emojiBtn, active && styles.emojiBtnActive]}
                        >
                          <Text style={styles.emojiBtnText}>{emoji}</Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Pressable
                    style={styles.actionRow}
                    onPress={() => {
                      setEditingMsg(null);
                      setReplyTo(actionMsg);
                      setActionMsg(null);
                    }}
                  >
                    <Reply size={18} color="#C7B8FF" />
                    <Text style={styles.actionRowText}>Reply</Text>
                  </Pressable>

                  <Pressable style={styles.actionRow} onPress={() => void handlePinToggle(actionMsg)}>
                    <Pin size={18} color="#C7B8FF" />
                    <Text style={styles.actionRowText}>{actionMsg.pinned_at ? "Unpin message" : "Pin message"}</Text>
                  </Pressable>

                  {FEATURES.aiAssistant && actionMsg.kind === "text" && !actionMsg.deleted_at ? (
                    <>
                      <Pressable
                        style={styles.actionRow}
                        onPress={() => {
                          const plain = readMessage(actionMsg, otherUser);
                          if (plain) {
                            setSmartReplyState({
                              text: plain,
                              mode: actionMsg.sender_id === user?.id ? "grammar" : "suggested_replies",
                            });
                          }
                          setActionMsg(null);
                        }}
                      >
                        <Sparkles size={18} color="#C7B8FF" />
                        <Text style={styles.actionRowText}>
                          {actionMsg.sender_id === user?.id ? "Rewrite with AI" : "AI reply ideas"}
                        </Text>
                      </Pressable>

                      <Pressable
                        style={styles.actionRow}
                        onPress={() => {
                          const plain = readMessage(actionMsg, otherUser);
                          if (plain) {
                            setTranslateTarget({ messageId: String(actionMsg.id), text: plain });
                          }
                          setActionMsg(null);
                        }}
                      >
                        <Languages size={18} color="#C7B8FF" />
                        <Text style={styles.actionRowText}>Translate message</Text>
                      </Pressable>
                    </>
                  ) : null}

                  {canEditMsg(actionMsg) ? (
                    <Pressable
                      style={styles.actionRow}
                      onPress={() => {
                        const existingPlain = readMessage(actionMsg, otherUser);
                        if (existingPlain !== null) {
                          setReplyTo(null);
                          setEditingMsg(actionMsg);
                          setText(existingPlain);
                        }
                        setActionMsg(null);
                      }}
                    >
                      <Pencil size={18} color="#C7B8FF" />
                      <Text style={styles.actionRowText}>Edit message</Text>
                    </Pressable>
                  ) : null}

                  {actionMsg.sender_id === user?.id ? (
                    <Pressable
                      style={styles.actionRow}
                      onPress={() => {
                        const target = actionMsg;
                        setActionMsg(null);
                        setConfirmDeleteMsg(target);
                      }}
                    >
                      <Trash2 size={18} color="#FF6B9A" />
                      <Text style={[styles.actionRowText, { color: "#FF6B9A" }]}>Delete message</Text>
                    </Pressable>
                  ) : !isDemo && typeof actionMsg.id === "number" ? (
                    <Pressable
                      style={styles.actionRow}
                      onPress={() => {
                        const id = Number(actionMsg.id);
                        setActionMsg(null);
                        setSafetyMenu({ messageId: id });
                      }}
                    >
                      <Shield size={18} color="#FF6B9A" />
                      <Text style={[styles.actionRowText, { color: "#FF6B9A" }]}>Report message</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : null}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Delete Confirmation Modal (Truthful Scope Disclaimer) */}
        <Modal
          visible={!!confirmDeleteMsg}
          transparent
          animationType="fade"
          onRequestClose={() => setConfirmDeleteMsg(null)}
        >
          <View style={safetyStyles.backdrop}>
            <View style={[safetyStyles.sheet, { padding: 20 }]}>
              <Text style={{ color: "#FFFFFF", fontSize: 18, fontFamily: "SpaceGrotesk_700Bold", marginBottom: 10 }}>
                Delete this message?
              </Text>
              <Text style={{ color: "#B9AECE", fontSize: 14, lineHeight: 20, marginBottom: 18 }}>
                Deleting replaces this message with a deleted notice for both people in Dateza. It cannot remove screenshots or copies already saved outside the app.
              </Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setConfirmDeleteMsg(null)}
                  style={{ flex: 1, padding: 12, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.08)", alignItems: "center" }}
                >
                  <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleDeleteConfirm()}
                  style={{ flex: 1, padding: 12, borderRadius: 12, backgroundColor: "#FF2E6E", alignItems: "center" }}
                >
                  <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Delete</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>

        <SmartReplyModal
          visible={!!smartReplyState}
          sourceText={smartReplyState?.text ?? ""}
          initialMode={smartReplyState?.mode ?? "suggested_replies"}
          onUseDraft={(draft) => setText(draft)}
          onClose={() => setSmartReplyState(null)}
        />

        <TranslateModal
          visible={!!translateTarget}
          messageId={translateTarget?.messageId ?? ""}
          originalText={translateTarget?.text ?? ""}
          onTranslated={(entry) =>
            setLocalTranslations((prev) => upsertLocalTranslation(prev, entry))
          }
          onClose={() => setTranslateTarget(null)}
        />

        <Modal visible={!!safetyMenu} transparent animationType="fade" onRequestClose={() => setSafetyMenu(null)}>
          <View style={safetyStyles.backdrop}>
            <View style={safetyStyles.sheet} accessibilityViewIsModal>
              {safetyMenu && (
                <SafetyActions
                  userId={otherUser?.id}
                  matchId={matchId}
                  name={otherUser?.name}
                  messageId={safetyMenu.messageId}
                  closed={unavailable}
                  onSafetyNumber={() => {
                    setSafetyMenu(null);
                    setShowSafetyNumber(true);
                  }}
                  onClose={() => setSafetyMenu(null)}
                  onConnectionEnded={() => {
                    setSafetyMenu(null);
                    setViewedPhoto(null);
                    setPickedPhoto(null);
                  }}
                />
              )}
            </View>
          </View>
        </Modal>
        <Modal
          visible={showSafetyNumber && !!otherUser}
          transparent
          animationType="fade"
          onRequestClose={() => setShowSafetyNumber(false)}
        >
          <View style={safetyStyles.backdrop}>
            <View style={safetyStyles.sheet} accessibilityViewIsModal>
              {otherUser && <SafetyNumber partner={otherUser} onClose={() => setShowSafetyNumber(false)} />}
            </View>
          </View>
        </Modal>
        <ProfileDetailsModal profile={unavailable ? null : viewedProfile} onClose={() => setViewedProfile(null)} matchId={photosMatchId} />
        <Modal
          visible={!unavailable && pickedPhoto !== null}
          transparent
          animationType="fade"
          onRequestClose={() => !uploadingPhoto && setPickedPhoto(null)}
        >
          <View style={[styles.modalOverlay, { padding: 24 }]}>
            <View style={{ width: "100%", maxWidth: 480, borderRadius: 20, backgroundColor: "#1B1035", padding: 20 }}>
              <Text style={{ color: "#FFFFFF", fontSize: 20, fontFamily: "SpaceGrotesk_600SemiBold", marginBottom: 16 }}>
                Send a photo
              </Text>
              {pickedPhoto && <MediaImage source={{ uri: pickedPhoto.uri }} style={{ width: "100%", height: 300 }} contentFit="contain" />}
              <Text style={{ color: "#B9AECE", fontSize: 14, lineHeight: 22, marginVertical: 16 }}>
                This photo will automatically delete after 12 hours.
              </Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Pressable
                  accessibilityRole="button"
                  disabled={uploadingPhoto}
                  onPress={() => setPickedPhoto(null)}
                  style={{ padding: 14, flex: 1, alignItems: "center" }}
                >
                  <Text style={{ color: "#FFFFFF" }}>Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={uploadingPhoto}
                  onPress={() => void sendPhoto()}
                  style={{ padding: 14, flex: 1, alignItems: "center", backgroundColor: "#7C5CFF", borderRadius: 12 }}
                >
                  {uploadingPhoto ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: "#FFFFFF", fontWeight: "600" }}>Send photo</Text>}
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
        <Modal visible={!unavailable && viewedPhoto !== null} transparent animationType="fade" onRequestClose={() => setViewedPhoto(null)}>
          <View style={{ flex: 1, backgroundColor: "#07030F", paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close photo"
              onPress={() => setViewedPhoto(null)}
              style={{ alignSelf: "flex-end", padding: 16 }}
            >
              <X color="#FFFFFF" size={24} />
            </Pressable>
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
          <Pressable onPress={() => setShowAttachmentSheet(false)} style={styles.modalOverlay}>
            <Pressable onPress={(e) => e.stopPropagation()} style={styles.modalSheet}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Share Attachment</Text>
                <Pressable onPress={() => setShowAttachmentSheet(false)} style={styles.modalCloseBtn}>
                  <X size={16} color="#FFFFFF" />
                </Pressable>
              </View>

              <View style={styles.attachmentGrid}>
                {attachmentOptions.map((item) => (
                  <Pressable
                    key={item.label}
                    onPress={() => void handleAttachmentOption(item.label)}
                    style={({ pressed }) => [styles.attachmentItem, pressed && { opacity: 0.7 }]}
                  >
                    <View
                      style={[
                        styles.attachmentIcon,
                        { backgroundColor: item.bg, borderColor: item.border, borderWidth: 1 },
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
  safeArea: { flex: 1, backgroundColor: "#0E0720" },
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
  headerName: { color: "#FFFFFF", fontFamily: "Inter_700Bold", fontSize: 15, fontWeight: "bold" },
  headerStatus: { color: "#9A8FB8", fontSize: 11, fontFamily: "Inter_400Regular" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: "#1B1035",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },

  // In-thread search
  searchBarWrap: {
    backgroundColor: "#160C30",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.06)",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  searchBarRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1B1035",
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  searchInput: { flex: 1, color: "#FFFFFF", fontSize: 13, fontFamily: "Inter_400Regular", padding: 0 },
  searchResultsWrap: { marginTop: 8 },
  searchScopeText: { color: "#9A8FB8", fontSize: 11, fontFamily: "Inter_400Regular", marginBottom: 4 },
  searchHitRow: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: "rgba(124,92,255,0.12)",
    marginBottom: 4,
  },
  searchHitText: { color: "#E8E1FF", fontSize: 12, fontFamily: "Inter_400Regular" },

  // Pinned & Outbox banners
  pinnedBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: "rgba(124,92,255,0.14)",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(124,92,255,0.25)",
  },
  pinnedBannerMain: { flex: 1, flexDirection: "row", alignItems: "center", paddingRight: 10 },
  pinnedBannerTitle: { color: "#C7B8FF", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  pinnedBannerPreview: { color: "#FFFFFF", fontSize: 12, fontFamily: "Inter_400Regular" },
  outboxBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: "rgba(255,46,110,0.14)",
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,46,110,0.25)",
  },
  outboxBannerText: { color: "#FFB3C9", fontSize: 12, fontFamily: "Inter_500Medium" },
  outboxRetryBtn: { backgroundColor: "#FF2E6E", paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
  outboxRetryTxt: { color: "#FFFFFF", fontSize: 11, fontFamily: "Inter_700Bold" },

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
  dateLabelText: { color: "#9A8FB8", fontSize: 11, fontFamily: "Inter_400Regular" },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 80 },
  emptyText: {
    color: "#9A8FB8",
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    paddingHorizontal: 40,
    lineHeight: 24,
  },
  typingPillWrap: { alignItems: "flex-start", marginBottom: 8 },
  typingPill: {
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(124,92,255,0.35)",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  typingPillText: { color: "#C7B8FF", fontSize: 12, fontFamily: "Inter_500Medium" },

  // Bubble
  bubbleRow: { flexDirection: "row", marginBottom: 14 },
  bubbleRowMe: { justifyContent: "flex-end" },
  bubbleRowThem: { justifyContent: "flex-start" },
  bubbleColumn: { maxWidth: "80%" },
  bubble: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 22,
  },
  bubbleMe: { backgroundColor: "#7C5CFF", borderTopRightRadius: 4 },
  bubbleThem: {
    backgroundColor: "#1B1035",
    borderTopLeftRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
  },
  bubbleDeleted: { backgroundColor: "rgba(27,16,53,0.45)", borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" },
  bubbleHighlighted: { borderWidth: 2, borderColor: "#E8E1FF" },
  bubbleText: { color: "#FFFFFF", fontFamily: "Inter_400Regular", fontSize: 15, lineHeight: 20 },
  deletedText: { color: "#9A8FB8", fontStyle: "italic", fontFamily: "Inter_400Regular", fontSize: 14 },
  bubbleLocked: { fontStyle: "italic", opacity: 0.8 },
  bubbleSending: { opacity: 0.72 },
  bubbleFailed: {
    backgroundColor: "rgba(255, 46, 110, 0.18)",
    borderWidth: 1,
    borderColor: "rgba(255, 46, 110, 0.6)",
  },
  bubbleFooter: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", marginTop: 4, gap: 6 },
  bubbleTime: { fontSize: 10, fontFamily: "Inter_400Regular", color: "rgba(255, 255, 255, 0.65)" },
  bubbleTimeFailed: { color: "#FF8FB1", fontFamily: "Inter_600SemiBold" },
  msgMenuBtn: { padding: 2 },

  // Reply quote inside bubble
  replyQuote: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 6,
  },
  replyQuoteMe: { borderLeftColor: "#E8E1FF", backgroundColor: "rgba(14,7,32,0.22)" },
  replyQuoteThem: { borderLeftColor: "#7C5CFF", backgroundColor: "rgba(124,92,255,0.14)" },
  replyQuoteAuthor: { color: "#E8E1FF", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  replyQuoteBody: { color: "rgba(255,255,255,0.8)", fontSize: 12, fontFamily: "Inter_400Regular" },
  pinnedTag: { flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 4 },
  pinnedTagText: { color: "#E6DEFF", fontSize: 10, fontFamily: "Inter_600SemiBold" },

  // Reactions
  reactionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 4 },
  reactionChip: {
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  reactionChipMine: { borderColor: "#7C5CFF", backgroundColor: "rgba(124,92,255,0.22)" },
  reactionChipText: { color: "#FFFFFF", fontSize: 12 },

  // Composer context bar
  contextBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#160C30",
    borderTopWidth: 1,
    borderTopColor: "rgba(124,92,255,0.3)",
  },
  contextBarTitle: { color: "#C7B8FF", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  contextBarBody: { color: "#FFFFFF", fontSize: 13, fontFamily: "Inter_400Regular" },

  // Input
  blockNotice: { paddingHorizontal: 16, paddingTop: 12 },
  sendError: { color: "#FF8FB1", fontSize: 13, lineHeight: 19, paddingHorizontal: 16, paddingTop: 8, fontFamily: "Inter_400Regular" },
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
  input: { color: "#FFFFFF", fontFamily: "Inter_400Regular", fontSize: 15, flex: 1, padding: 0 },
  sendBtn: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  sendBtnActive: { backgroundColor: "#7C5CFF" },
  sendBtnInactive: {
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.05)",
    opacity: 0.5,
  },

  // Action Sheet & Modals
  modalOverlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.55)" },
  actionSheet: {
    backgroundColor: "#160C30",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 20,
    paddingBottom: 34,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.1)",
  },
  emojiBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: "#1B1035",
    borderRadius: 18,
    padding: 8,
    marginBottom: 14,
  },
  emojiBtn: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  emojiBtnActive: { backgroundColor: "rgba(124,92,255,0.35)" },
  emojiBtnText: { fontSize: 20 },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 13,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  actionRowText: { color: "#FFFFFF", fontSize: 15, fontFamily: "Inter_500Medium" },

  modalSheet: {
    backgroundColor: "#0E0720",
    borderTopLeftRadius: 36,
    borderTopRightRadius: 36,
    padding: 24,
    paddingBottom: 40,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.1)",
  },
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 24 },
  modalTitle: { color: "#FFFFFF", fontFamily: "SpaceGrotesk_700Bold", fontSize: 18, fontWeight: "bold" },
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
  attachmentGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-evenly" },
  attachmentItem: { width: "30%", alignItems: "center", marginBottom: 24 },
  attachmentIcon: { width: 56, height: 56, borderRadius: 16, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  attachmentLabel: { color: "#9A8FB8", fontFamily: "Inter_500Medium", fontSize: 12, textAlign: "center" },
  translationBox: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.18)",
  },
  translationHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  translationLabel: { color: "#C7B8FF", fontSize: 10, fontWeight: "700" },
  translationText: { color: "#F5F2FF", fontSize: 13, lineHeight: 18 },
  translationNotice: { color: "#B9AECE", fontSize: 10, marginTop: 4 },
  scamWarningBox: {
    marginTop: 8,
    padding: 8,
    borderRadius: 10,
    backgroundColor: "rgba(255,46,110,0.14)",
    borderWidth: 1,
    borderColor: "rgba(255,107,154,0.35)",
  },
  scamWarningTitle: { color: "#FFB3C9", fontSize: 11, fontWeight: "700", marginBottom: 2 },
  scamWarningText: { color: "#F5D7E1", fontSize: 11, lineHeight: 15 },
  scamReportBtn: {
    marginTop: 6,
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: "rgba(255,46,110,0.28)",
  },
  scamReportBtnText: { color: "#FFFFFF", fontSize: 11, fontWeight: "700" },
});

const safetyStyles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "#000B" },
  sheet: { width: "100%", maxWidth: 440, maxHeight: "92%", borderRadius: 20, backgroundColor: "#1B1035" },
});
