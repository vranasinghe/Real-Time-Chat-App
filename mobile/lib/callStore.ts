// UPG-09: Client-side WebRTC Call Store coordinating Socket.IO signaling,
// WebRtcSession media lifecycle, incoming call overlay, multi-device dismissal, and duration timer.

import { create } from "zustand";
import type { Socket } from "socket.io-client";
import { isCallingSupported } from "@/lib/features";
import {
  acceptCallRest,
  cancelCallRest,
  createCall,
  declineCallRest,
  endCallRest,
  getActiveCall,
  getIceConfig,
  type CallRecord,
  type CallType,
} from "@/lib/callsApi";
import { classifyMediaError, WebRtcSession } from "@/lib/webrtc";

export interface IncomingCallInvite {
  call: CallRecord;
  callerName: string;
}

interface CallStoreState {
  activeCall: CallRecord | null;
  incomingInvite: IncomingCallInvite | null;
  role: "caller" | "callee" | null;
  peerName: string;
  peerAvatar: string | null;
  uiStatus: "idle" | "calling" | "ringing" | "connecting" | "connected" | "reconnecting" | "ended" | "error";
  muted: boolean;
  cameraOff: boolean;
  speakerOn: boolean;
  cameraCount: number;
  turnConfigured: boolean;
  relayOnlyActive: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  durationSeconds: number;
  error: string | null;
  warning: string | null;

  startOutgoingCall: (matchId: string, callType: CallType, peer: { name: string; avatar?: string | null }) => Promise<CallRecord | null>;
  acceptIncomingCall: (peerAvatar?: string | null) => Promise<CallRecord | null>;
  declineIncomingCall: () => Promise<void>;
  hangUp: () => Promise<void>;
  toggleMute: () => void;
  toggleCamera: () => void;
  switchCamera: () => Promise<void>;
  toggleSpeaker: () => void;
  syncActiveCallFromServer: () => Promise<void>;
  teardown: (reason?: string, showNotice?: string | null) => void;
}

let boundSocket: Socket | null = null;
let rtcSession: WebRtcSession | null = null;
let durationTimer: ReturnType<typeof setInterval> | null = null;
let pendingOfferForCallee: { callId: string; sdp: RTCSessionDescriptionInit } | null = null;
let pendingIceForCall: { callId: string; candidate: RTCIceCandidateInit }[] = [];

function stopDurationTimer() {
  if (durationTimer) {
    clearInterval(durationTimer);
    durationTimer = null;
  }
}

function startDurationTimer() {
  stopDurationTimer();
  const startedAt = Date.now();
  durationTimer = setInterval(() => {
    useCallStore.setState({ durationSeconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) });
  }, 1000);
}

function emitSocket(event: string, payload: Record<string, unknown>): Promise<{ ok?: boolean; call?: CallRecord; error?: string; code?: string }> {
  return new Promise((resolve) => {
    if (!boundSocket || !boundSocket.connected) {
      resolve({ ok: false, code: "socket_disconnected", error: "Realtime connection is offline." });
      return;
    }
    boundSocket.emit(event, payload, (ack?: { ok?: boolean; call?: CallRecord; error?: string; code?: string }) => {
      resolve(ack || { ok: false });
    });
  });
}

function createRtcSessionForCall(callId: string) {
  if (rtcSession) rtcSession.close();
  rtcSession = new WebRtcSession({
    onLocalStream: (stream) => useCallStore.setState({ localStream: stream }),
    onRemoteStream: (stream) => useCallStore.setState({ remoteStream: stream }),
    onIceCandidate: (candidate) => {
      if (!boundSocket || !boundSocket.connected) return;
      boundSocket.emit("call:ice-candidate", { call_id: callId, candidate });
    },
    onConnectionState: (state) => {
      const current = useCallStore.getState();
      if (!current.activeCall || current.activeCall.id !== callId) return;
      if (state === "connected") {
        if (current.uiStatus !== "connected") startDurationTimer();
        useCallStore.setState({ uiStatus: "connected", error: null });
        void emitSocket("call:state", { call_id: callId, state: "CONNECTED" });
      } else if (state === "connecting") {
        useCallStore.setState({ uiStatus: "connecting" });
        void emitSocket("call:state", { call_id: callId, state: "CONNECTING" });
      } else if (state === "reconnecting") {
        useCallStore.setState({ uiStatus: "reconnecting" });
      } else if (state === "failed") {
        useCallStore.setState({
          uiStatus: "error",
          error: "Call connection failed. Check your network or TURN relay settings.",
        });
        void emitSocket("call:state", { call_id: callId, state: "FAILED", reason: "ice_failed" });
      }
    },
    onCameraCount: (count) => useCallStore.setState({ cameraCount: count }),
    onMediaWarning: (warning) => useCallStore.setState({ warning }),
  });
  return rtcSession;
}

export function bindCallSocket(socket: Socket | null) {
  if (boundSocket === socket) return;
  if (boundSocket) {
    boundSocket.off("call:invite");
    boundSocket.off("call:ringing");
    boundSocket.off("call:accepted");
    boundSocket.off("call:answered_elsewhere");
    boundSocket.off("call:declined");
    boundSocket.off("call:cancelled");
    boundSocket.off("call:missed");
    boundSocket.off("call:ended");
    boundSocket.off("call:offer");
    boundSocket.off("call:answer");
    boundSocket.off("call:ice-candidate");
    boundSocket.off("call:state");
  }
  boundSocket = socket;
  if (!socket) return;

  socket.on("call:invite", (payload: { call: CallRecord; caller_name?: string }) => {
    if (!isCallingSupported() || !payload?.call) return;
    const state = useCallStore.getState();
    if (state.activeCall) return;
    useCallStore.setState({
      incomingInvite: {
        call: payload.call,
        callerName: payload.caller_name || payload.call.caller_name || "Match",
      },
    });
  });

  socket.on("call:ringing", (payload: { call: CallRecord }) => {
    const cur = useCallStore.getState();
    if (cur.activeCall?.id === payload?.call?.id) {
      useCallStore.setState({ activeCall: payload.call, uiStatus: "ringing" });
    }
  });

  socket.on("call:accepted", async (payload: { call: CallRecord }) => {
    const cur = useCallStore.getState();
    if (!payload?.call || cur.activeCall?.id !== payload.call.id || cur.role !== "caller") return;
    useCallStore.setState({ activeCall: payload.call, uiStatus: "connecting" });
    try {
      const iceCfg = await getIceConfig();
      useCallStore.setState({
        turnConfigured: iceCfg.turnConfigured,
        relayOnlyActive: iceCfg.iceTransportPolicy === "relay",
      });
      if (!rtcSession) createRtcSessionForCall(payload.call.id);
      rtcSession!.initPeerConnection(iceCfg);
      const offer = await rtcSession!.createOffer();
      const ack = await emitSocket("call:offer", { call_id: payload.call.id, sdp: offer });
      if (!ack.ok) {
        useCallStore.setState({ uiStatus: "error", error: ack.error || "Failed to send call offer." });
      }
      // Flush any ICE candidates received early
      const early = pendingIceForCall.filter((x) => x.callId === payload.call.id);
      pendingIceForCall = pendingIceForCall.filter((x) => x.callId !== payload.call.id);
      for (const item of early) {
        await rtcSession!.addRemoteIceCandidate(item.candidate);
      }
    } catch (err) {
      useCallStore.setState({
        uiStatus: "error",
        error: err instanceof Error ? err.message : "Could not establish peer connection.",
      });
    }
  });

  socket.on("call:answered_elsewhere", (payload: { call_id: string }) => {
    const cur = useCallStore.getState();
    if (cur.incomingInvite?.call.id === payload?.call_id) {
      useCallStore.setState({ incomingInvite: null });
    }
  });

  socket.on("call:offer", async (payload: { call_id: string; sdp: RTCSessionDescriptionInit }) => {
    const cur = useCallStore.getState();
    if (!payload?.call_id || !payload?.sdp) return;
    if (cur.activeCall?.id !== payload.call_id || !rtcSession) {
      pendingOfferForCallee = { callId: payload.call_id, sdp: payload.sdp };
      return;
    }
    try {
      const answer = await rtcSession.handleRemoteOffer(payload.sdp);
      await emitSocket("call:answer", { call_id: payload.call_id, sdp: answer });
    } catch (err) {
      useCallStore.setState({
        uiStatus: "error",
        error: err instanceof Error ? err.message : "Could not process incoming call offer.",
      });
    }
  });

  socket.on("call:answer", async (payload: { call_id: string; sdp: RTCSessionDescriptionInit }) => {
    const cur = useCallStore.getState();
    if (!payload?.call_id || !payload?.sdp || cur.activeCall?.id !== payload.call_id || !rtcSession) return;
    try {
      await rtcSession.handleRemoteAnswer(payload.sdp);
    } catch (err) {
      useCallStore.setState({
        uiStatus: "error",
        error: err instanceof Error ? err.message : "Could not complete call handshake.",
      });
    }
  });

  socket.on("call:ice-candidate", async (payload: { call_id: string; candidate: RTCIceCandidateInit }) => {
    const cur = useCallStore.getState();
    if (!payload?.call_id || !payload?.candidate) return;
    if (cur.activeCall?.id !== payload.call_id || !rtcSession) {
      pendingIceForCall.push({ callId: payload.call_id, candidate: payload.candidate });
      return;
    }
    await rtcSession.addRemoteIceCandidate(payload.candidate);
  });

  const handleTerminal = (call: CallRecord | undefined, message: string) => {
    const cur = useCallStore.getState();
    if (call && cur.incomingInvite?.call.id === call.id) {
      useCallStore.setState({ incomingInvite: null });
    }
    if (call && cur.activeCall?.id === call.id) {
      useCallStore.getState().teardown("remote_terminal", message);
    }
  };

  socket.on("call:declined", (p: { call?: CallRecord }) => handleTerminal(p?.call, "Call declined."));
  socket.on("call:cancelled", (p: { call?: CallRecord }) => handleTerminal(p?.call, "Call cancelled."));
  socket.on("call:missed", (p: { call?: CallRecord }) => handleTerminal(p?.call, "No answer (missed call)."));
  socket.on("call:ended", (p: { call?: CallRecord; reason?: string }) => {
    const reasonText =
      p?.reason === "blocked"
        ? "Call ended because this conversation is no longer available."
        : p?.reason === "unmatched"
          ? "Call ended because the match was ended."
          : p?.reason === "account_suspended" || p?.reason === "session_revoked"
            ? "Call ended due to an account security change."
            : "Call ended.";
    handleTerminal(p?.call, reasonText);
  });
}

export const useCallStore = create<CallStoreState>((set, get) => ({
  activeCall: null,
  incomingInvite: null,
  role: null,
  peerName: "",
  peerAvatar: null,
  uiStatus: "idle",
  muted: false,
  cameraOff: false,
  speakerOn: true,
  cameraCount: 0,
  turnConfigured: false,
  relayOnlyActive: false,
  localStream: null,
  remoteStream: null,
  durationSeconds: 0,
  error: null,
  warning: null,

  startOutgoingCall: async (matchId, callType, peer) => {
    if (!isCallingSupported()) {
      set({ error: "Audio and video calling is currently supported on Web browsers only." });
      return null;
    }
    get().teardown("restart", null);
    set({
      role: "caller",
      peerName: peer.name,
      peerAvatar: peer.avatar ?? null,
      uiStatus: "calling",
      muted: false,
      cameraOff: callType === "audio",
      durationSeconds: 0,
      error: null,
      warning: null,
    });

    try {
      // Acquire media permissions first so user sees immediate device errors before ringing the peer
      const tempSession = createRtcSessionForCall("pending");
      const media = await tempSession.startLocalMedia(callType === "video");
      const { call } = await createCall(matchId, callType);
      // Re-bind callbacks with real callId while keeping the acquired MediaStream
      const oldSession = rtcSession;
      rtcSession = null;
      const realSession = createRtcSessionForCall(call.id);
      // Transfer local stream cleanly without re-prompting
      (realSession as unknown as { localStream: MediaStream | null }).localStream = media.stream;
      set({
        activeCall: call,
        uiStatus: "ringing",
        cameraOff: !media.hasVideo,
        localStream: media.stream,
      });
      if (oldSession) {
        // Release old wrapper reference without stopping tracks we just transferred
        (oldSession as unknown as { localStream: MediaStream | null }).localStream = null;
        oldSession.close();
      }
      return call;
    } catch (err) {
      if (rtcSession) {
        rtcSession.close();
        rtcSession = null;
      }
      const classified = classifyMediaError(err, callType === "video");
      const msg =
        err instanceof Error && classified.code === "unknown" ? err.message : classified.message;
      set({ uiStatus: "error", error: msg, activeCall: null, role: null });
      return null;
    }
  },

  acceptIncomingCall: async (peerAvatar = null) => {
    const invite = get().incomingInvite;
    if (!invite || !isCallingSupported()) return null;
    const call = invite.call;
    set({
      incomingInvite: null,
      activeCall: call,
      role: "callee",
      peerName: invite.callerName,
      peerAvatar,
      uiStatus: "connecting",
      muted: false,
      cameraOff: call.call_type === "audio",
      durationSeconds: 0,
      error: null,
      warning: null,
    });

    try {
      const session = createRtcSessionForCall(call.id);
      const media = await session.startLocalMedia(call.call_type === "video");
      const iceCfg = await getIceConfig();
      set({
        cameraOff: !media.hasVideo,
        turnConfigured: iceCfg.turnConfigured,
        relayOnlyActive: iceCfg.iceTransportPolicy === "relay",
      });
      session.initPeerConnection(iceCfg);

      const ack = await emitSocket("call:accept", { call_id: call.id });
      const acceptedCall = ack.ok && ack.call ? ack.call : (await acceptCallRest(call.id, boundSocket?.id)).call;
      set({ activeCall: acceptedCall, uiStatus: "connecting" });

      if (pendingOfferForCallee && pendingOfferForCallee.callId === call.id) {
        const offer = pendingOfferForCallee.sdp;
        pendingOfferForCallee = null;
        const answer = await session.handleRemoteOffer(offer);
        await emitSocket("call:answer", { call_id: call.id, sdp: answer });
      }
      const early = pendingIceForCall.filter((x) => x.callId === call.id);
      pendingIceForCall = pendingIceForCall.filter((x) => x.callId !== call.id);
      for (const item of early) {
        await session.addRemoteIceCandidate(item.candidate);
      }
      return acceptedCall;
    } catch (err) {
      if (rtcSession) {
        rtcSession.close();
        rtcSession = null;
      }
      const classified = classifyMediaError(err, call.call_type === "video");
      const msg =
        err instanceof Error && classified.code === "unknown" ? err.message : classified.message;
      set({ uiStatus: "error", error: msg });
      void declineCallRest(call.id).catch(() => {});
      return null;
    }
  },

  declineIncomingCall: async () => {
    const invite = get().incomingInvite;
    set({ incomingInvite: null });
    if (!invite) return;
    const ack = await emitSocket("call:decline", { call_id: invite.call.id });
    if (!ack.ok) {
      await declineCallRest(invite.call.id).catch(() => {});
    }
  },

  hangUp: async () => {
    const { activeCall, role } = get();
    if (activeCall) {
      const isRingingCaller =
        role === "caller" && (activeCall.state === "CREATED" || activeCall.state === "RINGING");
      const ack = await emitSocket(isRingingCaller ? "call:cancel" : "call:hangup", { call_id: activeCall.id });
      if (!ack.ok) {
        if (isRingingCaller) await cancelCallRest(activeCall.id).catch(() => {});
        else await endCallRest(activeCall.id).catch(() => {});
      }
    }
    get().teardown("local_hangup", "Call ended.");
  },

  toggleMute: () => {
    const next = !get().muted;
    rtcSession?.setMuted(next);
    set({ muted: next });
  },

  toggleCamera: () => {
    const next = !get().cameraOff;
    rtcSession?.setCameraOff(next);
    set({ cameraOff: next });
  },

  switchCamera: async () => {
    if (!rtcSession) return;
    try {
      const switched = await rtcSession.switchCamera();
      if (!switched) {
        set({ warning: "No secondary camera detected on this device." });
      }
    } catch (err) {
      set({ warning: err instanceof Error ? err.message : "Could not switch camera." });
    }
  },

  toggleSpeaker: () => {
    set((s) => ({ speakerOn: !s.speakerOn }));
  },

  syncActiveCallFromServer: async () => {
    if (!isCallingSupported()) return;
    try {
      const { call } = await getActiveCall();
      const cur = get();
      if (!call && cur.activeCall) {
        cur.teardown("server_closed", "Call ended.");
      } else if (call && !cur.activeCall && !cur.incomingInvite && call.state === "RINGING") {
        set({
          incomingInvite: {
            call,
            callerName: call.caller_name || "Match",
          },
        });
      }
    } catch {
      // Ignore transient offline errors
    }
  },

  teardown: (_reason, showNotice = null) => {
    stopDurationTimer();
    pendingOfferForCallee = null;
    pendingIceForCall = [];
    if (rtcSession) {
      rtcSession.close();
      rtcSession = null;
    }
    set({
      activeCall: null,
      role: null,
      localStream: null,
      remoteStream: null,
      uiStatus: showNotice ? "ended" : "idle",
      error: showNotice,
      warning: null,
      durationSeconds: 0,
    });
  },
}));
