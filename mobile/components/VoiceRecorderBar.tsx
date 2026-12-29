import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Pause, Play, Send, Square, Trash2 } from "lucide-react-native";
import {
  MAX_VOICE_DURATION_MS,
  startVoiceRecording,
  type RecordedVoiceClip,
  type VoiceRecorderHandle,
} from "@/lib/voice";
import { formatVoiceDuration } from "@/lib/voiceCrypto";

interface Props {
  onSend: (clip: RecordedVoiceClip) => Promise<void>;
  onCancel: () => void;
  onError: (message: string) => void;
}

export function VoiceRecorderBar({ onSend, onCancel, onError }: Props) {
  const [phase, setPhase] = useState<"starting" | "recording" | "paused" | "preview" | "sending">("starting");
  const [durationMs, setDurationMs] = useState(0);
  const [level, setLevel] = useState(0.2);
  const [clip, setClip] = useState<RecordedVoiceClip | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);

  const handleRef = useRef<VoiceRecorderHandle | null>(null);
  const webAudioRef = useRef<HTMLAudioElement | null>(null);
  const nativeSoundRef = useRef<{ unloadAsync: () => Promise<unknown>; playAsync: () => Promise<unknown>; pauseAsync: () => Promise<unknown> } | null>(null);

  const cleanupPreviewAudio = () => {
    if (webAudioRef.current) {
      webAudioRef.current.pause();
      webAudioRef.current.src = "";
      webAudioRef.current = null;
    }
    if (nativeSoundRef.current) {
      const s = nativeSoundRef.current;
      nativeSoundRef.current = null;
      void s.unloadAsync().catch(() => {});
    }
    setPreviewPlaying(false);
  };

  useEffect(() => {
    let mounted = true;
    void startVoiceRecording({
      onTick: (dur, lvl) => {
        if (!mounted) return;
        setDurationMs(dur);
        setLevel(lvl);
      },
      onMaxReached: (recorded) => {
        if (!mounted) {
          recorded.release();
          return;
        }
        handleRef.current = null;
        setClip(recorded);
        setDurationMs(recorded.durationMs);
        setPhase("preview");
      },
      onInterrupted: (reason) => {
        if (!mounted) return;
        handleRef.current = null;
        onError(reason);
        onCancel();
      },
    })
      .then((handle) => {
        if (!mounted) {
          void handle.cancel();
          return;
        }
        handleRef.current = handle;
        setPhase("recording");
      })
      .catch((err) => {
        if (!mounted) return;
        onError(err instanceof Error ? err.message : "Could not start recording.");
        onCancel();
      });

    return () => {
      mounted = false;
      cleanupPreviewAudio();
      if (handleRef.current) {
        void handleRef.current.cancel();
        handleRef.current = null;
      }
    };
  }, [onCancel, onError]);

  useEffect(() => {
    return () => {
      clip?.release();
    };
  }, [clip]);

  const handleDiscard = async () => {
    cleanupPreviewAudio();
    if (handleRef.current) {
      await handleRef.current.cancel();
      handleRef.current = null;
    }
    clip?.release();
    setClip(null);
    onCancel();
  };

  const handlePauseResume = async () => {
    const h = handleRef.current;
    if (!h || !h.canPause) return;
    if (phase === "recording") {
      await h.pause();
      setPhase("paused");
    } else if (phase === "paused") {
      await h.resume();
      setPhase("recording");
    }
  };

  const handleStop = async () => {
    const h = handleRef.current;
    if (!h) return;
    handleRef.current = null;
    try {
      const recorded = await h.stop();
      setClip(recorded);
      setDurationMs(recorded.durationMs);
      setPhase("preview");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not finish recording.");
      onCancel();
    }
  };

  const handleTogglePreview = async () => {
    if (!clip?.previewUri) return;
    if (previewPlaying) {
      if (Platform.OS === "web") webAudioRef.current?.pause();
      else await nativeSoundRef.current?.pauseAsync().catch(() => {});
      setPreviewPlaying(false);
      return;
    }
    try {
      if (Platform.OS === "web") {
        if (!webAudioRef.current) {
          const audio = new window.Audio(clip.previewUri);
          audio.onended = () => setPreviewPlaying(false);
          webAudioRef.current = audio;
        }
        await webAudioRef.current.play();
        setPreviewPlaying(true);
      } else {
        const { Audio } = await import("expo-av");
        if (!nativeSoundRef.current) {
          const { sound } = await Audio.Sound.createAsync({ uri: clip.previewUri }, { shouldPlay: false }, (s) => {
            if (s.isLoaded && s.didJustFinish) setPreviewPlaying(false);
          });
          nativeSoundRef.current = sound;
        }
        await nativeSoundRef.current.playAsync();
        setPreviewPlaying(true);
      }
    } catch {
      setPreviewPlaying(false);
    }
  };

  const handleConfirmSend = async () => {
    if (!clip || phase === "sending") return;
    cleanupPreviewAudio();
    setPhase("sending");
    try {
      await onSend(clip);
      clip.release();
      setClip(null);
      onCancel();
    } catch (err) {
      setPhase("preview");
      onError(err instanceof Error ? err.message : "Could not send voice message.");
    }
  };

  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Discard voice recording"
        disabled={phase === "sending"}
        onPress={() => void handleDiscard()}
        style={styles.discardBtn}
      >
        <Trash2 size={18} color="#FF6B9A" />
      </Pressable>

      {phase === "starting" ? (
        <View style={styles.center}>
          <ActivityIndicator size="small" color="#7C5CFF" />
          <Text style={styles.label}>Requesting microphone…</Text>
        </View>
      ) : phase === "recording" || phase === "paused" ? (
        <>
          <View style={styles.center}>
            <View style={[styles.dot, phase === "paused" && { backgroundColor: "#F59E0B" }]} />
            <Text style={styles.timer}>
              {formatVoiceDuration(durationMs)} / {formatVoiceDuration(MAX_VOICE_DURATION_MS)}
            </Text>
            <View style={[styles.meterTrack]}>
              <View style={[styles.meterFill, { width: `${Math.round(level * 100)}%` }]} />
            </View>
          </View>
          {handleRef.current?.canPause ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={phase === "paused" ? "Resume recording" : "Pause recording"}
              onPress={() => void handlePauseResume()}
              style={styles.secondaryBtn}
            >
              {phase === "paused" ? <Play size={16} color="#FFFFFF" /> : <Pause size={16} color="#FFFFFF" />}
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop recording to preview"
            onPress={() => void handleStop()}
            style={styles.stopBtn}
          >
            <Square size={15} color="#FFFFFF" fill="#FFFFFF" />
          </Pressable>
        </>
      ) : (
        <>
          <View style={styles.center}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={previewPlaying ? "Pause preview" : "Play preview"}
              disabled={phase === "sending"}
              onPress={() => void handleTogglePreview()}
              style={styles.secondaryBtn}
            >
              {previewPlaying ? <Pause size={15} color="#FFFFFF" /> : <Play size={15} color="#FFFFFF" />}
            </Pressable>
            <Text style={styles.timer}>Preview · {formatVoiceDuration(durationMs)}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send encrypted voice message"
            disabled={phase === "sending"}
            onPress={() => void handleConfirmSend()}
            style={styles.sendBtn}
          >
            {phase === "sending" ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Send size={16} color="#FFFFFF" fill="#FFFFFF" />
            )}
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: "#160C30",
    borderTopWidth: 1,
    borderTopColor: "rgba(124,92,255,0.35)",
    gap: 10,
  },
  discardBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(255,46,110,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  center: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#FF2E6E" },
  label: { color: "#B9AECE", fontSize: 13, fontFamily: "Inter_500Medium" },
  timer: { color: "#FFFFFF", fontSize: 13, fontFamily: "Inter_600SemiBold" },
  meterTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.1)", overflow: "hidden" },
  meterFill: { height: "100%", backgroundColor: "#7C5CFF", borderRadius: 3 },
  secondaryBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#1B1035",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  stopBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "#FF2E6E",
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#7C5CFF",
    alignItems: "center",
    justifyContent: "center",
  },
});
