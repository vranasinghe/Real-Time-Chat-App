// Pure, Node-testable voice message metadata, validation, waveform, and formatting helpers (UPG-05).

export const MIN_VOICE_DURATION_MS = 500;
export const MAX_VOICE_DURATION_MS = 120_000; // 2 minutes
export const MAX_VOICE_BYTES = 3 * 1024 * 1024; // 3 MB plaintext audio max
export const ALLOWED_VOICE_CODECS = [
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/m4a",
  "audio/aac",
  "audio/mpeg",
] as const;

export type VoiceCodec = (typeof ALLOWED_VOICE_CODECS)[number];

export interface VoiceMessagePayload {
  id: string;
  key: string;
  codec: VoiceCodec;
  duration_ms: number;
  waveform?: number[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function normalizeVoiceCodec(raw: string | null | undefined): VoiceCodec | null {
  if (!raw) return null;
  const base = raw.split(";")[0].trim().toLowerCase();
  return (ALLOWED_VOICE_CODECS as readonly string[]).includes(base) ? (base as VoiceCodec) : null;
}

export function normalizeWaveform(samples: number[] | undefined, targetBars = 24): number[] {
  if (!Array.isArray(samples) || samples.length === 0) {
    return Array.from({ length: targetBars }, () => 0.25);
  }
  const out: number[] = [];
  for (let i = 0; i < targetBars; i++) {
    const idx = Math.min(samples.length - 1, Math.floor((i / targetBars) * samples.length));
    const v = Number(samples[idx]);
    const clamped = Number.isFinite(v) ? Math.max(0.08, Math.min(1, v)) : 0.2;
    out.push(Math.round(clamped * 100) / 100);
  }
  return out;
}

export function serializeVoiceContent(payload: VoiceMessagePayload): string {
  const codec = normalizeVoiceCodec(payload.codec);
  if (!UUID_RE.test(payload.id)) throw new Error("Invalid voice note id.");
  if (!KEY_RE.test(payload.key)) throw new Error("Invalid voice attachment key.");
  if (!codec) throw new Error("Unsupported voice codec.");
  const duration = Math.round(payload.duration_ms);
  if (!Number.isInteger(duration) || duration < MIN_VOICE_DURATION_MS || duration > MAX_VOICE_DURATION_MS) {
    throw new Error("Voice duration out of allowed bounds.");
  }
  return JSON.stringify({
    id: payload.id,
    key: payload.key,
    codec,
    duration_ms: duration,
    ...(payload.waveform?.length ? { waveform: normalizeWaveform(payload.waveform) } : {}),
  });
}

export function parseVoiceContent(raw: string | null | undefined): VoiceMessagePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const codec = normalizeVoiceCodec(parsed.codec);
    if (
      typeof parsed.id !== "string" ||
      !UUID_RE.test(parsed.id) ||
      typeof parsed.key !== "string" ||
      !KEY_RE.test(parsed.key) ||
      !codec ||
      typeof parsed.duration_ms !== "number" ||
      !Number.isFinite(parsed.duration_ms) ||
      parsed.duration_ms < MIN_VOICE_DURATION_MS ||
      parsed.duration_ms > MAX_VOICE_DURATION_MS
    ) {
      return null;
    }
    return {
      id: parsed.id,
      key: parsed.key,
      codec,
      duration_ms: Math.round(parsed.duration_ms),
      waveform: Array.isArray(parsed.waveform) ? normalizeWaveform(parsed.waveform) : undefined,
    };
  } catch {
    return null;
  }
}

export function formatVoiceDuration(ms: number): string {
  const safe = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
