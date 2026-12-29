// Cross-platform voice recording, encrypted upload/download, and optional transcription client (UPG-05).
//
// Platform strategy (Expo SDK 54):
//   - Web: standard browser MediaDevices.getUserMedia + MediaRecorder + Web Audio AnalyserNode;
//     decrypted playback via short-lived in-memory Blob URLs revoked on cleanup.
//   - Native (iOS / Android): installed `expo-av` Audio.Recording / Audio.Sound with temporary
//     cache cleanup on unload (migration path to `expo-audio` documented in 05_VOICE_MESSAGE_DESIGN.md).
//   - Unsupported browsers/devices: `isVoiceRecordingSupported()` returns false so UI never renders
//     pretend recording controls.

import { Platform } from "react-native";
import { apiJson, authFetch } from "./api";
import { lockVoice } from "./e2ee";
import { openVoice, toBase64 } from "./e2ee/core";
import { readLocalFile } from "./media";
import {
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  normalizeVoiceCodec,
  normalizeWaveform,
  parseVoiceContent,
  serializeVoiceContent,
  type VoiceCodec,
  type VoiceMessagePayload,
} from "./voiceCrypto";

export {
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_MS,
  MIN_VOICE_DURATION_MS,
  parseVoiceContent,
  type VoiceCodec,
  type VoiceMessagePayload,
};

export interface RecordedVoiceClip {
  bytes: Uint8Array;
  codec: VoiceCodec;
  durationMs: number;
  waveform: number[];
  /** Temporary in-memory preview URL (Web blob URL); call `release()` when done. */
  previewUri: string | null;
  release: () => void;
}

export interface VoiceRecorderHandle {
  canPause: boolean;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<RecordedVoiceClip>;
  cancel: () => Promise<void>;
}

export function isVoiceRecordingSupported(): boolean {
  if (Platform.OS === "web") {
    return (
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function" &&
      typeof MediaRecorder !== "undefined"
    );
  }
  return Platform.OS === "ios" || Platform.OS === "android";
}

function pickWebMimeType(): { mimeType: string; codec: VoiceCodec } {
  const candidates: { mimeType: string; codec: VoiceCodec }[] = [
    { mimeType: "audio/webm;codecs=opus", codec: "audio/webm" },
    { mimeType: "audio/webm", codec: "audio/webm" },
    { mimeType: "audio/mp4", codec: "audio/mp4" },
    { mimeType: "audio/ogg;codecs=opus", codec: "audio/ogg" },
  ];
  if (typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function") {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    }
  }
  return { mimeType: "audio/webm", codec: "audio/webm" };
}

/**
 * Requests microphone permission and begins recording a voice clip.
 * Calls `onTick(durationMs, level)` periodically and auto-stops at MAX_VOICE_DURATION_MS.
 */
export async function startVoiceRecording(opts: {
  onTick?: (durationMs: number, level: number) => void;
  onMaxReached?: (clip: RecordedVoiceClip) => void;
  onInterrupted?: (reason: string) => void;
}): Promise<VoiceRecorderHandle> {
  if (!isVoiceRecordingSupported()) {
    throw new Error("Voice recording is not supported on this browser or device.");
  }

  if (Platform.OS === "web") {
    return startWebRecording(opts);
  }
  return startNativeRecording(opts);
}

async function startWebRecording({
  onTick,
  onMaxReached,
  onInterrupted,
}: {
  onTick?: (durationMs: number, level: number) => void;
  onMaxReached?: (clip: RecordedVoiceClip) => void;
  onInterrupted?: (reason: string) => void;
}): Promise<VoiceRecorderHandle> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      throw new Error("Microphone permission was denied. Allow microphone access in your browser settings to record voice messages.");
    }
    throw new Error("Could not access your microphone. Check that a microphone is connected.");
  }

  const { mimeType, codec } = pickWebMimeType();
  const chunks: Blob[] = [];
  const samples: number[] = [];
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let dataArray: Uint8Array<ArrayBuffer> | null = null;

  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      dataArray = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    }
  } catch {
    // Waveform metering is optional; recording continues cleanly
  }

  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  let elapsedMs = 0;
  let segmentStart = Date.now();
  let paused = false;
  let stopped = false;

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  recorder.onerror = () => {
    cleanupStream();
    onInterrupted?.("Recording was interrupted.");
  };

  const cleanupStream = () => {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    stream.getTracks().forEach((t) => t.stop());
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  };

  const currentDuration = () => (paused ? elapsedMs : elapsedMs + (Date.now() - segmentStart));

  const readLevel = () => {
    if (!analyser || !dataArray) return 0.35;
    analyser.getByteTimeDomainData(dataArray);
    let sumSq = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const v = (dataArray[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / dataArray.length);
    return Math.min(1, Math.max(0.1, rms * 3.5));
  };

  const stopInternal = async (): Promise<RecordedVoiceClip> => {
    if (stopped) throw new Error("Recording already stopped.");
    stopped = true;
    const durationMs = currentDuration();

    const clipBytes = await new Promise<Uint8Array>((resolve, reject) => {
      recorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: codec });
          const buf = await blob.arrayBuffer();
          resolve(new Uint8Array(buf));
        } catch (e) {
          reject(e);
        } finally {
          cleanupStream();
        }
      };
      try {
        if (recorder.state !== "inactive") recorder.stop();
        else {
          cleanupStream();
          resolve(new Uint8Array());
        }
      } catch (e) {
        cleanupStream();
        reject(e);
      }
    });

    if (durationMs < MIN_VOICE_DURATION_MS || clipBytes.length === 0) {
      throw new Error("Recording is too short. Hold or record for at least 1 second.");
    }
    if (clipBytes.length > MAX_VOICE_BYTES) {
      throw new Error("Voice recording exceeded the 3 MB size limit.");
    }

    const previewBlob = new Blob([clipBytes as BlobPart], { type: codec });
    const previewUri = URL.createObjectURL(previewBlob);

    return {
      bytes: clipBytes,
      codec,
      durationMs: Math.min(MAX_VOICE_DURATION_MS, Math.max(MIN_VOICE_DURATION_MS, Math.round(durationMs))),
      waveform: normalizeWaveform(samples),
      previewUri,
      release: () => URL.revokeObjectURL(previewUri),
    };
  };

  let tickTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    if (paused || stopped) return;
    const dur = currentDuration();
    const lvl = readLevel();
    samples.push(lvl);
    onTick?.(dur, lvl);
    if (dur >= MAX_VOICE_DURATION_MS) {
      void stopInternal()
        .then((clip) => onMaxReached?.(clip))
        .catch((err) => onInterrupted?.(err instanceof Error ? err.message : "Recording stopped."));
    }
  }, 150);

  recorder.start(250);

  return {
    canPause: typeof recorder.pause === "function" && typeof recorder.resume === "function",
    pause: async () => {
      if (paused || stopped || recorder.state !== "recording") return;
      elapsedMs += Date.now() - segmentStart;
      paused = true;
      recorder.pause();
    },
    resume: async () => {
      if (!paused || stopped || recorder.state !== "paused") return;
      segmentStart = Date.now();
      paused = false;
      recorder.resume();
    },
    stop: stopInternal,
    cancel: async () => {
      if (stopped) return;
      stopped = true;
      recorder.onstop = () => cleanupStream();
      try {
        if (recorder.state !== "inactive") recorder.stop();
        else cleanupStream();
      } catch {
        cleanupStream();
      }
    },
  };
}

async function startNativeRecording({
  onTick,
  onMaxReached,
  onInterrupted,
}: {
  onTick?: (durationMs: number, level: number) => void;
  onMaxReached?: (clip: RecordedVoiceClip) => void;
  onInterrupted?: (reason: string) => void;
}): Promise<VoiceRecorderHandle> {
  const { Audio } = await import("expo-av");
  const perm = await Audio.requestPermissionsAsync();
  if (!perm.granted) {
    throw new Error("Microphone permission was denied. Enable microphone access in device settings.");
  }

  await Audio.setAudioModeAsync({
    allowsRecordingIOS: true,
    playsInSilentModeIOS: true,
  });

  const samples: number[] = [];
  const { recording } = await Audio.Recording.createAsync(
    Audio.RecordingOptionsPresets.HIGH_QUALITY,
    (status) => {
      if (status.isRecording) {
        const dur = status.durationMillis ?? 0;
        const db = typeof status.metering === "number" ? status.metering : -35;
        const lvl = Math.min(1, Math.max(0.1, (db + 60) / 60));
        samples.push(lvl);
        onTick?.(dur, lvl);
        if (dur >= MAX_VOICE_DURATION_MS && !stopped) {
          void stopInternal()
            .then((clip) => onMaxReached?.(clip))
            .catch((err) => onInterrupted?.(err instanceof Error ? err.message : "Recording stopped."));
        }
      }
    },
    200
  );

  let stopped = false;

  const stopInternal = async (): Promise<RecordedVoiceClip> => {
    if (stopped) throw new Error("Recording already stopped.");
    stopped = true;
    const status = await recording.getStatusAsync();
    await recording.stopAndUnloadAsync();
    await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true }).catch(() => {});

    const uri = recording.getURI();
    const durationMs = status.durationMillis ?? 0;
    if (!uri || durationMs < MIN_VOICE_DURATION_MS) {
      throw new Error("Recording is too short. Record for at least 1 second.");
    }
    const buf = await readLocalFile(uri);
    const bytes = new Uint8Array(buf);
    // Clean up temporary recorded file immediately after reading into memory
    try {
      const { File } = await import("expo-file-system");
      new File(uri).delete();
    } catch {
      // Best-effort cleanup
    }
    if (bytes.length > MAX_VOICE_BYTES) {
      throw new Error("Voice recording exceeded the 3 MB size limit.");
    }
    const codec: VoiceCodec = "audio/mp4";
    return {
      bytes,
      codec,
      durationMs: Math.min(MAX_VOICE_DURATION_MS, Math.max(MIN_VOICE_DURATION_MS, Math.round(durationMs))),
      waveform: normalizeWaveform(samples),
      previewUri: `data:${codec};base64,${toBase64(bytes)}`,
      release: () => {},
    };
  };

  return {
    canPause: true,
    pause: async () => {
      if (!stopped) await recording.pauseAsync();
    },
    resume: async () => {
      if (!stopped) await recording.startAsync();
    },
    stop: stopInternal,
    cancel: async () => {
      if (stopped) return;
      stopped = true;
      const uri = recording.getURI();
      await recording.stopAndUnloadAsync().catch(() => {});
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true }).catch(() => {});
      if (uri) {
        try {
          const { File } = await import("expo-file-system");
          new File(uri).delete();
        } catch {
          // Best-effort cleanup
        }
      }
    },
  };
}

/**
 * Encrypts voice bytes on device (`lockVoice`) and uploads ciphertext to POST /api/voice.
 * Never uploads plaintext audio. Returns metadata & serialized payload to seal in the E2EE message.
 */
export async function uploadEncryptedVoiceNote(
  clip: Pick<RecordedVoiceClip, "bytes" | "codec" | "durationMs" | "waveform">,
  matchId: string
): Promise<{ id: string; expiresAt: string; durationMs: number; content: string }> {
  const codec = normalizeVoiceCodec(clip.codec);
  if (!codec) throw new Error("Unsupported audio format.");
  if (!clip.bytes.length || clip.bytes.length > MAX_VOICE_BYTES) {
    throw new Error("Voice notes must be 3 MB or smaller.");
  }
  const { key, sealed } = lockVoice(clip.bytes);
  const qs = new URLSearchParams({
    matchId,
    durationMs: String(Math.round(clip.durationMs)),
    codec,
  });
  const uploaded = await apiJson<{ id: string; expires_at: string; duration_ms: number }>(
    `/api/voice?${qs.toString()}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: sealed as BodyInit,
    }
  );
  const content = serializeVoiceContent({
    id: uploaded.id,
    key,
    codec,
    duration_ms: uploaded.duration_ms,
    waveform: clip.waveform,
  });
  return { id: uploaded.id, expiresAt: uploaded.expires_at, durationMs: uploaded.duration_ms, content };
}

/** Downloads ciphertext from GET /api/voice/:id and decrypts strictly in memory. */
export async function fetchAndDecryptVoiceNote(content: string): Promise<{
  bytes: Uint8Array;
  payload: VoiceMessagePayload;
}> {
  const payload = parseVoiceContent(content);
  if (!payload) throw new Error("Invalid encrypted voice message.");
  const res = await authFetch(`/api/voice/${payload.id}`);
  if (res.status === 404) throw new Error("This voice note has expired or is no longer available.");
  if (!res.ok) throw new Error(`Could not download voice note (HTTP ${res.status}).`);
  const sealed = new Uint8Array(await res.arrayBuffer());
  const bytes = openVoice(payload.key, sealed);
  return { bytes, payload };
}

export interface TranscriptionResult {
  text: string;
  language: string;
  language_evaluation_status: string;
  provider: string;
  model: string | null;
  stored: false;
}

/**
 * Sends ONE user-selected decrypted recording for ephemeral transcription with explicit consent.
 * Never persists transcripts or audio on the server.
 */
export async function requestVoiceTranscription(
  bytes: Uint8Array,
  codec: VoiceCodec,
  language: "en" | "si" | "ta",
  consentConfirmed: boolean
): Promise<TranscriptionResult> {
  if (!consentConfirmed) {
    throw new Error("Explicit consent is required before sending a recording for transcription.");
  }
  return apiJson<TranscriptionResult>("/api/voice/transcribe", {
    method: "POST",
    body: JSON.stringify({
      audio_base64: toBase64(bytes),
      codec,
      language,
      consent_confirmed: true,
    }),
  });
}
