#!/usr/bin/env python3
"""
UPG-09 Real Web-to-Web WebRTC Audio & Video Verification Harness.
Launches two real Chromium contexts (Alice & Bob) with synthetic media devices
(--use-fake-device-for-media-stream --use-fake-ui-for-media-stream) against the
real Dateza Express + Socket.IO backend and verifies:
  1. Real 1:1 WebRTC audio-only call: DTLS-SRTP connected + inbound-rtp audio bytes > 0 on BOTH peers + verified duration.
  2. Real 1:1 WebRTC video+audio call: DTLS-SRTP connected + inbound-rtp video framesDecoded > 0 and audio bytes > 0 on BOTH peers.
  3. Mid-call block terminates the active call immediately across Socket.IO.
"""

import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE_URL = os.environ["WEBRTC_TEST_BASE_URL"]
ALICE_TOKEN = os.environ["WEBRTC_TEST_ALICE_TOKEN"]
BOB_TOKEN = os.environ["WEBRTC_TEST_BOB_TOKEN"]
BOB_ID = os.environ["WEBRTC_TEST_BOB_ID"]
MATCH_ID = os.environ["WEBRTC_TEST_MATCH_ID"]

HARNESS_HTML = """<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Dateza WebRTC Verification Peer</title>
  <script src="__BASE__/socket.io/socket.io.js"></script>
</head>
<body>
  <video id="local" autoplay playsinline muted></video>
  <video id="remote" autoplay playsinline></video>
  <script>
    window.__peer = {
      socket: null,
      pc: null,
      localStream: null,
      remoteStream: null,
      callId: null,
      lastEndReason: null,
      endedCount: 0,
      pendingIce: [],
      remoteDescSet: false,
      async init(baseUrl, token) {
        this.baseUrl = baseUrl;
        this.token = token;
        this.socket = io(baseUrl, { auth: { token }, transports: ["polling", "websocket"], reconnection: false });
        await new Promise((resolve, reject) => {
          this.socket.once("connect", resolve);
          this.socket.once("connect_error", reject);
        });

        this.socket.on("call:offer", async (payload) => {
          this.callId = payload.call_id;
          await this.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          this.remoteDescSet = true;
          for (const c of this.pendingIce.splice(0)) {
            await this.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.socket.emit("call:answer", { call_id: this.callId, sdp: { type: "answer", sdp: answer.sdp } });
        });

        this.socket.on("call:answer", async (payload) => {
          await this.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          this.remoteDescSet = true;
          for (const c of this.pendingIce.splice(0)) {
            await this.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
        });

        this.socket.on("call:ice-candidate", async (payload) => {
          if (!this.pc || !this.remoteDescSet) {
            this.pendingIce.push(payload.candidate);
            return;
          }
          await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
        });

        this.socket.on("call:ended", (payload) => {
          this.lastEndReason = payload && payload.reason ? payload.reason : "ended";
          this.endedCount += 1;
          this.cleanup();
        });
      },

      async preparePeer(wantVideo) {
        this.cleanup();
        this.remoteDescSet = false;
        this.pendingIce = [];
        this.lastEndReason = null;
        const iceRes = await fetch(this.baseUrl + "/api/calls/ice-config", {
          headers: { Authorization: "Bearer " + this.token },
        });
        const iceCfg = await iceRes.json();
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo });
        document.getElementById("local").srcObject = this.localStream;

        this.pc = new RTCPeerConnection({ iceServers: iceCfg.iceServers || [] });
        this.remoteStream = new MediaStream();
        document.getElementById("remote").srcObject = this.remoteStream;

        for (const t of this.localStream.getTracks()) {
          this.pc.addTrack(t, this.localStream);
        }
        this.pc.ontrack = (ev) => {
          if (ev.track && !this.remoteStream.getTracks().some((x) => x.id === ev.track.id)) {
            this.remoteStream.addTrack(ev.track);
          }
        };
        this.pc.onicecandidate = (ev) => {
          if (ev.candidate && this.callId) {
            this.socket.emit("call:ice-candidate", { call_id: this.callId, candidate: ev.candidate.toJSON() });
          }
        };
      },

      async startCall(matchId, callType) {
        await this.preparePeer(callType === "video");
        const res = await fetch(this.baseUrl + "/api/calls", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.token },
          body: JSON.stringify({ match_id: matchId, call_type: callType }),
        });
        const data = await res.json();
        if (res.status !== 201) throw new Error("createCall failed: " + JSON.stringify(data));
        this.callId = data.call.id;
        return this.callId;
      },

      waitInvite() {
        return new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error("invite timeout")), 6000);
          this.socket.once("call:invite", (p) => {
            clearTimeout(t);
            this.callId = p.call.id;
            resolve(p.call);
          });
        });
      },

      async acceptCall(callId, wantVideo) {
        this.callId = callId;
        await this.preparePeer(wantVideo);
        const ack = await new Promise((resolve) =>
          this.socket.emit("call:accept", { call_id: callId }, resolve)
        );
        if (!ack || !ack.ok) throw new Error("accept failed: " + JSON.stringify(ack));
        return ack.call;
      },

      async sendOffer(callId) {
        this.callId = callId;
        const offer = await this.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await this.pc.setLocalDescription(offer);
        const ack = await new Promise((resolve) =>
          this.socket.emit("call:offer", { call_id: callId, sdp: { type: "offer", sdp: offer.sdp } }, resolve)
        );
        if (!ack || !ack.ok) throw new Error("offer failed: " + JSON.stringify(ack));
      },

      async waitConnected(timeoutMs = 10000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          if (this.pc && (this.pc.connectionState === "connected" || this.pc.iceConnectionState === "connected" || this.pc.iceConnectionState === "completed")) {
            await new Promise((resolve) =>
              this.socket.emit("call:state", { call_id: this.callId, state: "CONNECTED" }, resolve)
            );
            return this.pc.connectionState || this.pc.iceConnectionState;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error("RTCPeerConnection did not reach connected; state=" + (this.pc && this.pc.connectionState) + " ice=" + (this.pc && this.pc.iceConnectionState));
      },

      async getMediaStats() {
        const report = await this.pc.getStats();
        let audioBytes = 0;
        let audioPackets = 0;
        let videoBytes = 0;
        let framesDecoded = 0;
        let dtlsCipher = null;
        let srtpCipher = null;
        report.forEach((s) => {
          if (s.type === "inbound-rtp" && s.kind === "audio") {
            audioBytes += s.bytesReceived || 0;
            audioPackets += s.packetsReceived || 0;
          }
          if (s.type === "inbound-rtp" && s.kind === "video") {
            videoBytes += s.bytesReceived || 0;
            framesDecoded += s.framesDecoded || 0;
          }
          if (s.type === "transport") {
            dtlsCipher = s.dtlsCipher || dtlsCipher;
            srtpCipher = s.srtpCipher || srtpCipher;
          }
        });
        return {
          connectionState: this.pc.connectionState,
          iceConnectionState: this.pc.iceConnectionState,
          audioBytes,
          audioPackets,
          videoBytes,
          framesDecoded,
          dtlsCipher,
          srtpCipher,
          remoteTracks: this.remoteStream ? this.remoteStream.getTracks().map((t) => t.kind) : [],
        };
      },

      async hangup() {
        const id = this.callId;
        const ack = await new Promise((resolve) =>
          this.socket.emit("call:hangup", { call_id: id }, resolve)
        );
        this.cleanup();
        return ack;
      },

      cleanup() {
        if (this.localStream) {
          this.localStream.getTracks().forEach((t) => t.stop());
          this.localStream = null;
        }
        if (this.pc) {
          this.pc.close();
          this.pc = null;
        }
      },
    };
  </script>
</body>
</html>
"""


def main():
    html = HARNESS_HTML.replace("__BASE__", BASE_URL)
    with sync_playwright() as p:
        launch_args = [
            "--no-sandbox",
            "--disable-gpu",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
        ]
        browser = None
        last_err = None
        for kwargs in (
            {"channel": "chrome"},
            {"channel": "msedge"},
            {"executable_path": r"C:\Program Files\Google\Chrome\Application\chrome.exe"},
            {"executable_path": r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"},
            {},
        ):
            try:
                browser = p.chromium.launch(headless=True, args=launch_args, **kwargs)
                break
            except Exception as err:
                last_err = err
        if browser is None:
            raise last_err
        ctx_a = browser.new_context(permissions=["microphone", "camera"])
        ctx_b = browser.new_context(permissions=["microphone", "camera"])
        page_a = ctx_a.new_page()
        page_b = ctx_b.new_page()

        # Route a synthetic origin under BASE_URL so fetch & Socket.IO share origin cleanly
        for page in (page_a, page_b):
            page.on("console", lambda m: print(f"[browser:{m.type}] {m.text}", file=sys.stderr) if m.type == "error" else None)
            page.route(f"{BASE_URL}/__webrtc_harness__", lambda route: route.fulfill(status=200, content_type="text/html", body=html))
            page.goto(f"{BASE_URL}/__webrtc_harness__")

        page_a.evaluate("([u, t]) => window.__peer.init(u, t)", [BASE_URL, ALICE_TOKEN])
        page_b.evaluate("([u, t]) => window.__peer.init(u, t)", [BASE_URL, BOB_TOKEN])

        # ---- Test 1: Real Web-to-Web Audio-Only Call ----
        page_b.evaluate("() => { window.__invP = window.__peer.waitInvite(); }")
        audio_call_id = page_a.evaluate("([m]) => window.__peer.startCall(m, 'audio')", [MATCH_ID])
        inv_audio = page_b.evaluate("() => window.__invP")
        assert inv_audio["id"] == audio_call_id, f"unexpected audio call invite: {inv_audio}"
        page_b.evaluate("([id]) => window.__peer.acceptCall(id, false)", [audio_call_id])
        page_a.evaluate("([id]) => window.__peer.sendOffer(id)", [audio_call_id])
        page_a.evaluate("() => window.__peer.waitConnected()")
        page_b.evaluate("() => window.__peer.waitConnected()")
        time.sleep(1.5)
        stats_a_audio = page_a.evaluate("() => window.__peer.getMediaStats()")
        stats_b_audio = page_b.evaluate("() => window.__peer.getMediaStats()")
        assert stats_a_audio["audioBytes"] > 0 and stats_a_audio["audioPackets"] > 0, f"Alice received no audio: {stats_a_audio}"
        assert stats_b_audio["audioBytes"] > 0 and stats_b_audio["audioPackets"] > 0, f"Bob received no audio: {stats_b_audio}"
        hangup_ack = page_a.evaluate("() => window.__peer.hangup()")
        assert hangup_ack["ok"] and hangup_ack["call"]["state"] == "ENDED", f"audio hangup failed: {hangup_ack}"
        assert hangup_ack["call"]["duration_seconds"] >= 1, f"expected duration >= 1s: {hangup_ack}"
        page_b.evaluate("() => window.__peer.cleanup()")

        # ---- Test 2: Real Web-to-Web Video + Audio Call + Mid-Call Block Termination ----
        page_b.evaluate("() => { window.__invP = window.__peer.waitInvite(); }")
        video_call_id = page_a.evaluate("([m]) => window.__peer.startCall(m, 'video')", [MATCH_ID])
        inv_video = page_b.evaluate("() => window.__invP")
        assert inv_video["id"] == video_call_id
        page_b.evaluate("([id]) => window.__peer.acceptCall(id, true)", [video_call_id])
        page_a.evaluate("([id]) => window.__peer.sendOffer(id)", [video_call_id])
        page_a.evaluate("() => window.__peer.waitConnected()")
        page_b.evaluate("() => window.__peer.waitConnected()")
        time.sleep(1.8)
        stats_a_video = page_a.evaluate("() => window.__peer.getMediaStats()")
        stats_b_video = page_b.evaluate("() => window.__peer.getMediaStats()")
        assert stats_a_video["audioBytes"] > 0 and stats_a_video["videoBytes"] > 0 and stats_a_video["framesDecoded"] > 0, f"Alice video failed: {stats_a_video}"
        assert stats_b_video["audioBytes"] > 0 and stats_b_video["videoBytes"] > 0 and stats_b_video["framesDecoded"] > 0, f"Bob video failed: {stats_b_video}"

        # Block Bob mid-call -> Bob must immediately receive call:ended with reason 'blocked'
        block_status = page_a.evaluate(
            """async ([base, tok, target]) => {
                const r = await fetch(base + '/api/safety/blocks', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
                    body: JSON.stringify({ userId: target }),
                });
                return r.status;
            }""",
            [BASE_URL, ALICE_TOKEN, BOB_ID],
        )
        assert block_status == 200, f"block failed: {block_status}"
        time.sleep(0.5)
        bob_reason = page_b.evaluate("() => window.__peer.lastEndReason")
        assert bob_reason == "blocked", f"expected Bob call terminated with reason 'blocked', got {bob_reason}"

        print(json.dumps({
            "ok": True,
            "audio_call": {
                "id": audio_call_id,
                "duration_seconds": hangup_ack["call"]["duration_seconds"],
                "alice": stats_a_audio,
                "bob": stats_b_audio,
            },
            "video_call": {
                "id": video_call_id,
                "alice": stats_a_video,
                "bob": stats_b_video,
                "block_termination_reason": bob_reason,
            },
        }, indent=2))
        browser.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"WEBRTC_BROWSER_VERIFY_FAILED: {exc}", file=sys.stderr)
        sys.exit(1)
