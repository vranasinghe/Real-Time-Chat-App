// UPG-09: WebRTC media & peer connection helpers (pure utilities + Web RTCPeerConnection controller).
// Kept free of React Native runtime imports so pure helpers are unit-testable in Node.

export interface IceConfigLike {
  iceServers: {
    urls: string | string[];
    username?: string;
    credential?: string;
  }[];
  iceTransportPolicy?: "all" | "relay";
  relayOnlyUnavailable?: boolean;
}

export interface ClassifiedMediaError {
  code: "permission_denied" | "device_not_found" | "device_busy" | "unsupported" | "unknown";
  message: string;
  canFallbackToAudio: boolean;
}

export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function classifyMediaError(err: unknown, requestedVideo: boolean): ClassifiedMediaError {
  const name = typeof err === "object" && err && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      code: "permission_denied",
      message: requestedVideo
        ? "Camera or microphone permission was denied. Allow media access in your browser settings and try again."
        : "Microphone permission was denied. Allow microphone access in your browser settings and try again.",
      canFallbackToAudio: false,
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return {
      code: "device_not_found",
      message: requestedVideo
        ? "Camera is unavailable on this device. You can continue with audio only."
        : "No microphone was found on this device.",
      canFallbackToAudio: requestedVideo,
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      code: "device_busy",
      message: "Your camera or microphone is currently in use by another application.",
      canFallbackToAudio: requestedVideo,
    };
  }
  if (name === "UnsupportedError") {
    return {
      code: "unsupported",
      message: "WebRTC calling is not supported in this browser.",
      canFallbackToAudio: false,
    };
  }
  return {
    code: "unknown",
    message: err instanceof Error && err.message ? err.message : "Could not access media devices.",
    canFallbackToAudio: requestedVideo,
  };
}

export function buildRtcConfiguration(iceConfig: IceConfigLike): RTCConfiguration {
  if (iceConfig.relayOnlyUnavailable) {
    throw new Error("Relay-only privacy mode requires TURN infrastructure, which is not configured.");
  }
  return {
    iceServers: (iceConfig.iceServers || []).map((s) => ({
      urls: s.urls,
      ...(s.username ? { username: s.username } : {}),
      ...(s.credential ? { credential: s.credential } : {}),
    })),
    iceTransportPolicy: iceConfig.iceTransportPolicy === "relay" ? "relay" : "all",
    bundlePolicy: "max-bundle",
    rtcpMuxPolicy: "require",
  };
}

export function canOfferCameraSwitch(videoDeviceCount: number): boolean {
  return Number.isInteger(videoDeviceCount) && videoDeviceCount >= 2;
}

// ---- Web Peer Connection Controller -------------------------------------------------

export interface WebRtcCallbacks {
  onLocalStream: (stream: MediaStream | null) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onIceCandidate: (candidate: RTCIceCandidateInit) => void;
  onConnectionState: (state: "connecting" | "connected" | "reconnecting" | "failed") => void;
  onCameraCount?: (count: number) => void;
  onMediaWarning?: (warning: string) => void;
}

export class WebRtcSession {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private remoteDescSet = false;
  private closed = false;
  private videoDeviceIds: string[] = [];
  private currentVideoDeviceIndex = 0;
  private callbacks: WebRtcCallbacks;

  constructor(callbacks: WebRtcCallbacks) {
    this.callbacks = callbacks;
  }

  async startLocalMedia(wantVideo: boolean): Promise<{ hasVideo: boolean; stream: MediaStream }> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      const e = new Error("WebRTC media capture is unavailable in this environment.");
      e.name = "UnsupportedError";
      throw e;
    }

    let stream: MediaStream;
    let hasVideo = false;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: wantVideo ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
      hasVideo = stream.getVideoTracks().length > 0;
    } catch (err) {
      const info = classifyMediaError(err, wantVideo);
      if (wantVideo && info.canFallbackToAudio) {
        // Camera unavailable -> gracefully fall back to audio-only and disclose clearly
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
        hasVideo = false;
        this.callbacks.onMediaWarning?.(info.message);
      } else {
        throw err;
      }
    }

    this.localStream = stream;
    this.callbacks.onLocalStream(stream);

    if (navigator.mediaDevices.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        this.videoDeviceIds = devices
          .filter((d) => d.kind === "videoinput" && d.deviceId)
          .map((d) => d.deviceId);
        this.callbacks.onCameraCount?.(this.videoDeviceIds.length);
      } catch {
        // Ignore device enumeration errors
      }
    }

    return { hasVideo, stream };
  }

  initPeerConnection(iceConfig: IceConfigLike): RTCPeerConnection {
    if (typeof window === "undefined" || typeof window.RTCPeerConnection === "undefined") {
      throw new Error("RTCPeerConnection is not available on this platform.");
    }
    const rtcConfig = buildRtcConfiguration(iceConfig);
    const pc = new window.RTCPeerConnection(rtcConfig);
    this.pc = pc;
    this.remoteStream = new window.MediaStream();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (event) => {
      if (this.closed || !event.candidate) return;
      const json = event.candidate.toJSON();
      if (json.candidate) {
        this.callbacks.onIceCandidate(json);
      }
    };

    pc.ontrack = (event) => {
      if (this.closed) return;
      const target = this.remoteStream || new window.MediaStream();
      this.remoteStream = target;
      if (event.streams && event.streams[0]) {
        for (const t of event.streams[0].getTracks()) {
          if (!target.getTracks().some((existing) => existing.id === t.id)) {
            target.addTrack(t);
          }
        }
      } else if (event.track) {
        if (!target.getTracks().some((existing) => existing.id === event.track.id)) {
          target.addTrack(event.track);
        }
      }
      this.callbacks.onRemoteStream(target);
    };

    const reportState = () => {
      if (this.closed || !this.pc) return;
      const conn = this.pc.connectionState;
      const ice = this.pc.iceConnectionState;
      if (conn === "connected" || ice === "connected" || ice === "completed") {
        this.callbacks.onConnectionState("connected");
      } else if (conn === "failed" || ice === "failed") {
        this.callbacks.onConnectionState("failed");
      } else if (conn === "disconnected" || ice === "disconnected") {
        this.callbacks.onConnectionState("reconnecting");
      } else if (conn === "connecting" || ice === "checking") {
        this.callbacks.onConnectionState("connecting");
      }
    };

    pc.onconnectionstatechange = reportState;
    pc.oniceconnectionstatechange = reportState;
    return pc;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    if (!this.pc) throw new Error("Peer connection not initialized");
    const offer = await this.pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: true,
    });
    await this.pc.setLocalDescription(offer);
    return { type: "offer", sdp: offer.sdp };
  }

  async handleRemoteOffer(offer: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    if (!this.pc) throw new Error("Peer connection not initialized");
    await this.pc.setRemoteDescription(new window.RTCSessionDescription(offer));
    this.remoteDescSet = true;
    await this.flushPendingCandidates();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return { type: "answer", sdp: answer.sdp };
  }

  async handleRemoteAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc) throw new Error("Peer connection not initialized");
    await this.pc.setRemoteDescription(new window.RTCSessionDescription(answer));
    this.remoteDescSet = true;
    await this.flushPendingCandidates();
  }

  async addRemoteIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.closed) return;
    if (!this.pc || !this.remoteDescSet) {
      this.pendingRemoteCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new window.RTCIceCandidate(candidate));
    } catch {
      // Ignore stale candidate race during close/renegotiation
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.pc || !this.remoteDescSet) return;
    const queued = this.pendingRemoteCandidates.splice(0, this.pendingRemoteCandidates.length);
    for (const c of queued) {
      try {
        await this.pc.addIceCandidate(new window.RTCIceCandidate(c));
      } catch {
        // Ignore stale candidate
      }
    }
  }

  setMuted(muted: boolean): void {
    if (!this.localStream) return;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !muted;
    }
  }

  setCameraOff(off: boolean): void {
    if (!this.localStream) return;
    for (const track of this.localStream.getVideoTracks()) {
      track.enabled = !off;
    }
  }

  async switchCamera(): Promise<boolean> {
    if (!this.localStream || !this.pc || this.videoDeviceIds.length < 2) return false;
    const nextIdx = (this.currentVideoDeviceIndex + 1) % this.videoDeviceIds.length;
    const nextDeviceId = this.videoDeviceIds[nextIdx];
    const nextStream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: nextDeviceId } },
      audio: false,
    });
    const newTrack = nextStream.getVideoTracks()[0];
    if (!newTrack) return false;

    const sender = this.pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (sender) await sender.replaceTrack(newTrack);

    for (const oldTrack of this.localStream.getVideoTracks()) {
      oldTrack.stop();
      this.localStream.removeTrack(oldTrack);
    }
    this.localStream.addTrack(newTrack);
    this.currentVideoDeviceIndex = nextIdx;
    this.callbacks.onLocalStream(this.localStream);
    return true;
  }

  close(): void {
    this.closed = true;
    this.pendingRemoteCandidates = [];
    this.remoteDescSet = false;
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }
    if (this.remoteStream) {
      for (const track of this.remoteStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.remoteStream = null;
    }
    if (this.pc) {
      try {
        this.pc.onicecandidate = null;
        this.pc.ontrack = null;
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    this.callbacks.onLocalStream(null);
    this.callbacks.onRemoteStream(null);
  }
}
