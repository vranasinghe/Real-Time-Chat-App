import { apiJson } from "@/lib/api";

export type CallType = "audio" | "video";

export type CallState =
  | "CREATED"
  | "RINGING"
  | "ACCEPTED"
  | "CONNECTING"
  | "CONNECTED"
  | "DECLINED"
  | "CANCELLED"
  | "MISSED"
  | "FAILED"
  | "ENDED";

export interface CallRecord {
  id: string;
  match_id: string;
  caller_id: string;
  callee_id: string;
  call_type: CallType;
  state: CallState;
  end_reason: string | null;
  created_at: string;
  ringing_at: string | null;
  accepted_at: string | null;
  connected_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  caller_name?: string;
  callee_name?: string;
}

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
  credentialType?: "password";
}

export interface IceConfigResponse {
  iceServers: IceServerEntry[];
  iceTransportPolicy: "all" | "relay";
  turnConfigured: boolean;
  relayOnlyRequested: boolean;
  relayOnlyUnavailable: boolean;
  ttlSeconds: number | null;
  expiresAt: string | null;
}

export function getIceConfig(): Promise<IceConfigResponse> {
  return apiJson<IceConfigResponse>("/api/calls/ice-config");
}

export function createCall(matchId: string, callType: CallType): Promise<{ call: CallRecord }> {
  return apiJson<{ call: CallRecord }>("/api/calls", {
    method: "POST",
    body: JSON.stringify({ match_id: matchId, call_type: callType }),
  });
}

export function getActiveCall(): Promise<{ call: CallRecord | null }> {
  return apiJson<{ call: CallRecord | null }>("/api/calls/active");
}

export function getCallHistory(matchId?: string, limit = 25): Promise<{ calls: CallRecord[] }> {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (matchId) qs.set("match_id", matchId);
  return apiJson<{ calls: CallRecord[] }>(`/api/calls/history?${qs.toString()}`);
}

export function acceptCallRest(callId: string, socketId?: string | null): Promise<{ call: CallRecord }> {
  return apiJson<{ call: CallRecord }>(`/api/calls/${encodeURIComponent(callId)}/accept`, {
    method: "POST",
    body: JSON.stringify({ socket_id: socketId ?? undefined }),
  });
}

export function declineCallRest(callId: string): Promise<{ call: CallRecord }> {
  return apiJson<{ call: CallRecord }>(`/api/calls/${encodeURIComponent(callId)}/decline`, {
    method: "POST",
  });
}

export function cancelCallRest(callId: string): Promise<{ call: CallRecord }> {
  return apiJson<{ call: CallRecord }>(`/api/calls/${encodeURIComponent(callId)}/cancel`, {
    method: "POST",
  });
}

export function endCallRest(callId: string): Promise<{ call: CallRecord }> {
  return apiJson<{ call: CallRecord }>(`/api/calls/${encodeURIComponent(callId)}/end`, {
    method: "POST",
  });
}
