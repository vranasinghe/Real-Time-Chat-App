import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Pause, Play, RefreshCw, FileText, X } from "lucide-react-native";
import type { Message } from "@/lib/types";
import { isMediaActive } from "@/lib/media";
import { fetchAndDecryptVoiceNote, requestVoiceTranscription, type TranscriptionResult } from "@/lib/voice";
import { formatVoiceDuration, normalizeWaveform, parseVoiceContent, type VoiceCodec } from "@/lib/voiceCrypto";
import { toBase64 } from "@/lib/e2ee/core";

interface Props {
  message: Message;
  /** Decrypted message body from useReadMessage (JSON VoiceMessagePayload when encrypted), or null if locked. */
  content: string | null;
  isMe: boolean;
  isDemo?: boolean;
}

export function VoiceMessagePlayer({ message, content, isMe, isDemo }: Props) {
  const payload = useMemo(() => (message.encrypted ? parseVoiceContent(content) : null), [message.encrypted, content]);
  const expired = !isMediaActive(message);
  const waveform = useMemo(() => normalizeWaveform(payload?.waveform, 24), [payload?.waveform]);
  const totalDurationMs = payload?.duration_ms ?? message.voice_duration_ms ?? 0;

  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(totalDurationMs);
  const [error, setError] = useState<string | null>(null);

  // Ephemeral transcription state (RAM only; never persisted)
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [transcriptLang, setTranscriptLang] = useState<"en" | "si" | "ta">("en");
  const [transcribing, setTranscribing] = useState(false);
  const [transcript, setTranscript] = useState<TranscriptionResult | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  const decryptedRef = useRef<{ bytes: Uint8Array; codec: VoiceCodec } | null>(null);
  const webAudioRef = useRef<HTMLAudioElement | null>(null);
  const webBlobUrlRef = useRef<string | null>(null);
  const nativeSoundRef = useRef<{ unloadAsync: () => Promise<unknown>; playAsync: () => Promise<unknown>; pauseAsync: () => Promise<unknown>; setPositionAsync: (ms: number) => Promise<unknown> } | null>(null);

  const releasePlayer = useCallback(() => {
    if (webAudioRef.current) {
      webAudioRef.current.pause();
      webAudioRef.current.src = "";
      webAudioRef.current = null;
    }
    if (webBlobUrlRef.current) {
      URL.revokeObjectURL(webBlobUrlRef.current);
      webBlobUrlRef.current = null;
    }
    if (nativeSoundRef.current) {
      const s = nativeSoundRef.current;
      nativeSoundRef.current = null;
      void s.unloadAsync().catch(() => {});
    }
    setPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      releasePlayer();
      decryptedRef.current = null;
    };
  }, [releasePlayer]);

  const ensureDecrypted = useCallback(async (): Promise<{ bytes: Uint8Array; codec: VoiceCodec } | null> => {
    if (decryptedRef.current) return decryptedRef.current;
    if (!message.encrypted || !content) return null;
    const { bytes, payload: parsed } = await fetchAndDecryptVoiceNote(content);
    decryptedRef.current = { bytes, codec: parsed.codec };
    setDurationMs(parsed.duration_ms);
    return decryptedRef.current;
  }, [message.encrypted, content]);

  const loadAudio = useCallback(async () => {
    if (expired) {
      setError("This voice message has expired.");
      return false;
    }
    if (message.encrypted && !payload) {
      setError("This voice message can’t be opened on this device.");
      return false;
    }

    setLoading(true);
    setError(null);
    try {
      let uri: string;
      if (message.encrypted) {
        const dec = await ensureDecrypted();
        if (!dec) throw new Error("Unable to decrypt voice message.");
        if (Platform.OS === "web") {
          const blob = new Blob([dec.bytes as BlobPart], { type: dec.codec });
          const blobUrl = URL.createObjectURL(blob);
          webBlobUrlRef.current = blobUrl;
          uri = blobUrl;
        } else {
          // Data URI avoids leaving persistent plaintext audio files on native flash storage
          uri = `data:${dec.codec};base64,${toBase64(dec.bytes)}`;
        }
      } else {
        // Offline demo local clip only
        uri = content || message.body;
      }

      if (Platform.OS === "web") {
        const audio = new window.Audio(uri);
        audio.ontimeupdate = () => {
          setPositionMs(Math.round(audio.currentTime * 1000));
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setDurationMs(Math.round(audio.duration * 1000));
          }
        };
        audio.onended = () => {
          setPlaying(false);
          setPositionMs(0);
        };
        audio.onerror = () => {
          setPlaying(false);
          setError("Could not play this audio format in your browser.");
        };
        webAudioRef.current = audio;
      } else {
        const { Audio } = await import("expo-av");
        await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true });
        const { sound } = await Audio.Sound.createAsync(
          { uri },
          { shouldPlay: false },
          (status) => {
            if (!status.isLoaded) return;
            setPositionMs(status.positionMillis ?? 0);
            if (typeof status.durationMillis === "number" && status.durationMillis > 0) {
              setDurationMs(status.durationMillis);
            }
            if (status.didJustFinish) {
              setPlaying(false);
              setPositionMs(0);
              void sound.setPositionAsync(0).catch(() => {});
            }
          }
        );
        nativeSoundRef.current = sound;
      }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load voice message.");
      return false;
    } finally {
      setLoading(false);
    }
  }, [expired, message.encrypted, message.body, payload, ensureDecrypted, content]);

  const handleTogglePlay = async () => {
    if (loading || expired) return;
    if (playing) {
      if (Platform.OS === "web") webAudioRef.current?.pause();
      else await nativeSoundRef.current?.pauseAsync().catch(() => {});
      setPlaying(false);
      return;
    }

    if (!webAudioRef.current && !nativeSoundRef.current) {
      const ok = await loadAudio();
      if (!ok) return;
    }

    try {
      if (Platform.OS === "web" && webAudioRef.current) {
        await webAudioRef.current.play();
        setPlaying(true);
      } else if (nativeSoundRef.current) {
        await nativeSoundRef.current.playAsync();
        setPlaying(true);
      }
    } catch (e) {
      setPlaying(false);
      setError(e instanceof Error ? e.message : "Playback failed.");
    }
  };

  const handleSeek = async (ratio: number) => {
    const targetMs = Math.max(0, Math.min(durationMs || totalDurationMs, Math.round(ratio * (durationMs || totalDurationMs))));
    setPositionMs(targetMs);
    if (Platform.OS === "web" && webAudioRef.current && Number.isFinite(webAudioRef.current.duration)) {
      webAudioRef.current.currentTime = targetMs / 1000;
    } else if (nativeSoundRef.current) {
      await nativeSoundRef.current.setPositionAsync(targetMs).catch(() => {});
    }
  };

  const handleRetry = () => {
    releasePlayer();
    decryptedRef.current = null;
    setError(null);
    void loadAudio();
  };

  const handleTranscribe = async () => {
    setTranscribing(true);
    setTranscriptError(null);
    try {
      const dec = await ensureDecrypted();
      if (!dec) throw new Error("Only encrypted voice notes can be transcribed.");
      const res = await requestVoiceTranscription(dec.bytes, dec.codec, transcriptLang, true);
      setTranscript(res);
      setShowConsentModal(false);
    } catch (e) {
      setTranscriptError(e instanceof Error ? e.message : "Could not transcribe voice note.");
    } finally {
      setTranscribing(false);
    }
  };

  if (expired) {
    return <Text style={styles.expiredText}>Voice message expired</Text>;
  }

  if (message.encrypted && !payload) {
    return <Text style={styles.expiredText}>This voice message can’t be opened on this device.</Text>;
  }

  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0;

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={playing ? "Pause voice message" : "Play voice message"}
          disabled={loading}
          onPress={() => void handleTogglePlay()}
          style={[styles.playBtn, isMe ? styles.playBtnMe : styles.playBtnThem]}
        >
          {loading ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : playing ? (
            <Pause size={16} color="#FFFFFF" fill="#FFFFFF" />
          ) : (
            <Play size={16} color="#FFFFFF" fill="#FFFFFF" />
          )}
        </Pressable>

        {/* Seekable 24-bar progress waveform */}
        <View style={styles.waveWrap}>
          {waveform.map((amp, i) => {
            const barRatio = (i + 1) / waveform.length;
            const filled = barRatio <= progress;
            return (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={`Seek to ${Math.round(barRatio * 100)}%`}
                onPress={() => void handleSeek(barRatio)}
                style={styles.barHit}
              >
                <View
                  style={[
                    styles.bar,
                    { height: Math.max(4, Math.round(amp * 24)) },
                    filled ? styles.barFilled : styles.barIdle,
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.metaRow}>
        <Text style={styles.durationText}>
          {playing || positionMs > 0 ? `${formatVoiceDuration(positionMs)} / ` : ""}
          {formatVoiceDuration(durationMs || totalDurationMs)}
        </Text>
        {!isDemo && message.encrypted ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Transcribe voice message"
            onPress={() => {
              setTranscriptError(null);
              setShowConsentModal(true);
            }}
            style={styles.transcribeLink}
          >
            <FileText size={11} color="#E6DEFF" />
            <Text style={styles.transcribeLinkText}>Transcribe</Text>
          </Pressable>
        ) : null}
      </View>

      {error ? (
        <View style={styles.errorRow}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={handleRetry} style={styles.retryBtn}>
            <RefreshCw size={11} color="#FFFFFF" />
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}

      {transcript ? (
        <View style={styles.transcriptBox}>
          <Text style={styles.transcriptHeader}>
            Transcript ({transcript.language.toUpperCase()} · Not saved)
          </Text>
          <Text style={styles.transcriptBody}>{transcript.text || "No speech detected."}</Text>
          {transcript.language !== "en" ? (
            <Text style={styles.transcriptNote}>
              Experimental language support — accuracy has not been verified by native-speaker review.
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* Explicit Consent Modal for Optional Transcription */}
      <Modal
        visible={showConsentModal}
        transparent
        animationType="fade"
        onRequestClose={() => !transcribing && setShowConsentModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Transcribe this voice note?</Text>
              <Pressable disabled={transcribing} onPress={() => setShowConsentModal(false)}>
                <X size={18} color="#9A8FB8" />
              </Pressable>
            </View>
            <Text style={styles.modalBody}>
              Only this single selected recording will be decrypted on your device and sent for temporary speech-to-text processing. Other voice messages are never uploaded, and neither the audio nor the transcript is stored on Dateza servers.
            </Text>

            <View style={styles.langRow}>
              {(
                [
                  ["en", "English"],
                  ["si", "Sinhala (Exp.)"],
                  ["ta", "Tamil (Exp.)"],
                ] as const
              ).map(([code, label]) => (
                <Pressable
                  key={code}
                  onPress={() => setTranscriptLang(code)}
                  style={[styles.langBtn, transcriptLang === code && styles.langBtnActive]}
                >
                  <Text style={styles.langBtnText}>{label}</Text>
                </Pressable>
              ))}
            </View>

            {transcriptError ? <Text style={styles.modalError}>{transcriptError}</Text> : null}

            <View style={styles.modalActions}>
              <Pressable
                disabled={transcribing}
                onPress={() => setShowConsentModal(false)}
                style={styles.cancelBtn}
              >
                <Text style={styles.btnText}>Cancel</Text>
              </Pressable>
              <Pressable
                disabled={transcribing}
                onPress={() => void handleTranscribe()}
                style={styles.confirmBtn}
              >
                {transcribing ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.btnText}>Agree & Transcribe</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { minWidth: 215 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  playBtnMe: { backgroundColor: "rgba(14,7,32,0.35)" },
  playBtnThem: { backgroundColor: "#7C5CFF" },
  waveWrap: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 28 },
  barHit: { flex: 1, alignItems: "center", justifyContent: "center", height: 28 },
  bar: { width: 3, borderRadius: 2 },
  barFilled: { backgroundColor: "#FFFFFF" },
  barIdle: { backgroundColor: "rgba(255,255,255,0.35)" },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 },
  durationText: { color: "rgba(255,255,255,0.8)", fontSize: 11, fontFamily: "Inter_500Medium" },
  transcribeLink: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2, paddingHorizontal: 6, borderRadius: 999, backgroundColor: "rgba(14,7,32,0.28)" },
  transcribeLinkText: { color: "#E6DEFF", fontSize: 10, fontFamily: "Inter_600SemiBold" },
  expiredText: { color: "#9A8FB8", fontStyle: "italic", fontSize: 13, fontFamily: "Inter_400Regular" },
  errorRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6, gap: 8 },
  errorText: { color: "#FFB3C9", fontSize: 11, flex: 1, fontFamily: "Inter_400Regular" },
  retryBtn: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "rgba(255,46,110,0.45)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  retryText: { color: "#FFFFFF", fontSize: 10, fontFamily: "Inter_600SemiBold" },
  transcriptBox: { marginTop: 8, padding: 8, borderRadius: 10, backgroundColor: "rgba(14,7,32,0.35)" },
  transcriptHeader: { color: "#C7B8FF", fontSize: 10, fontFamily: "Inter_600SemiBold", marginBottom: 2 },
  transcriptBody: { color: "#FFFFFF", fontSize: 12, lineHeight: 17, fontFamily: "Inter_400Regular" },
  transcriptNote: { color: "#B9AECE", fontSize: 10, marginTop: 4, fontStyle: "italic" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "center", alignItems: "center", padding: 20 },
  modalCard: { width: "100%", maxWidth: 400, backgroundColor: "#1B1035", borderRadius: 20, padding: 20, borderWidth: 1, borderColor: "rgba(255,255,255,0.1)" },
  modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  modalTitle: { color: "#FFFFFF", fontSize: 17, fontFamily: "SpaceGrotesk_700Bold" },
  modalBody: { color: "#B9AECE", fontSize: 13, lineHeight: 19, marginBottom: 14, fontFamily: "Inter_400Regular" },
  langRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  langBtn: { flex: 1, paddingVertical: 8, borderRadius: 10, backgroundColor: "#0E0720", borderWidth: 1, borderColor: "rgba(255,255,255,0.1)", alignItems: "center" },
  langBtnActive: { borderColor: "#7C5CFF", backgroundColor: "rgba(124,92,255,0.22)" },
  langBtnText: { color: "#FFFFFF", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  modalError: { color: "#FF8FB1", fontSize: 12, marginBottom: 10, fontFamily: "Inter_400Regular" },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 4 },
  cancelBtn: { flex: 1, paddingVertical: 11, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.08)", alignItems: "center" },
  confirmBtn: { flex: 1, paddingVertical: 11, borderRadius: 12, backgroundColor: "#7C5CFF", alignItems: "center" },
  btnText: { color: "#FFFFFF", fontSize: 13, fontFamily: "Inter_600SemiBold" },
});
