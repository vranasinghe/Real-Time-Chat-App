// Typed API client for UPG-06 AI communication & profile assistant endpoints.
// Zero provider credentials exist in the client bundle; all requests go through the authenticated Dateza backend.

import { apiJson } from "./api";
import type {
  AiLanguage,
  AiTone,
  PhotoQualityResult,
  ProfileAssistAction,
  SmartReplyMode,
} from "./aiHelpers";

export interface AiStatusResponse {
  features: {
    enabled: boolean;
    conversation_starters: boolean;
    smart_replies: boolean;
    translation: boolean;
    profile_assistant: boolean;
    photo_quality: boolean;
  };
  provider_mode: "rule_based" | "external_llm";
  external_llm_enabled: boolean;
  quota: {
    remaining: { hourly: number; daily: number; startersHourly: number };
    limits: { hourly: number; daily: number; startersHourly: number };
  };
  privacy: {
    private_text_stored: boolean;
    private_text_cached: boolean;
    autonomous_messaging_allowed: boolean;
    explicit_consent_required_for_private_text: boolean;
  };
}

export interface ConversationStartersResponse {
  suggestions: string[];
  source: "rule_based" | "llm";
  fallback_used: boolean;
  fallback_reason?: string;
  language: AiLanguage;
  tone: AiTone;
  shared_interests_used: string[];
  uses_private_chat_history: false;
  editable_draft_only: true;
  language_evaluation_status: string;
}

export interface SmartRepliesResponse {
  suggestions: string[];
  mode: SmartReplyMode;
  source: "rule_based" | "llm";
  external_processing_used: boolean;
  fallback_used: boolean;
  fallback_reason?: string;
  stored: false;
  editable_draft_only: true;
}

export interface TranslateResponse {
  original_text: string;
  translated_text: string;
  target_language: AiLanguage;
  detected_source: string;
  source: "llm" | "local_phrasebook";
  partial: boolean;
  external_processing_used: boolean;
  stored: false;
  language_evaluation_status: string;
  notice?: string;
}

export interface ProfileCompletenessCheck {
  key: string;
  label: string;
  weight: number;
  done: boolean;
  current: number | boolean;
}

export interface ProfileAssistResponse {
  action: ProfileAssistAction;
  suggestions?: string[];
  completeness: {
    score: number;
    checks: ProfileCompletenessCheck[];
    missing: string[];
  };
  interest_suggestions?: string[];
  source: "rule_based" | "llm" | "deterministic";
  fallback_used?: boolean;
  auto_published: false;
}

export function fetchAiStatus(): Promise<AiStatusResponse> {
  return apiJson<AiStatusResponse>("/api/ai/status", { method: "GET", retry: true });
}

export function fetchConversationStarters(params: {
  matchId: string;
  language?: AiLanguage;
  tone?: AiTone;
  seed?: number;
}): Promise<ConversationStartersResponse> {
  return apiJson<ConversationStartersResponse>("/api/ai/starters", {
    method: "POST",
    body: JSON.stringify({
      match_id: params.matchId,
      language: params.language ?? "en",
      tone: params.tone ?? "warm",
      seed: params.seed ?? 0,
    }),
  });
}

export function requestSmartReplies(params: {
  text: string;
  mode: SmartReplyMode;
  language?: AiLanguage;
  consentConfirmed: boolean;
}): Promise<SmartRepliesResponse> {
  return apiJson<SmartRepliesResponse>("/api/ai/smart-replies", {
    method: "POST",
    body: JSON.stringify({
      text: params.text,
      mode: params.mode,
      language: params.language ?? "en",
      consent_confirmed: params.consentConfirmed,
    }),
  });
}

export function requestMessageTranslation(params: {
  text: string;
  targetLanguage: AiLanguage;
  consentConfirmed: boolean;
}): Promise<TranslateResponse> {
  return apiJson<TranslateResponse>("/api/ai/translate", {
    method: "POST",
    body: JSON.stringify({
      text: params.text,
      target_language: params.targetLanguage,
      consent_confirmed: params.consentConfirmed,
    }),
  });
}

export function requestProfileAssist(params: {
  action: ProfileAssistAction;
  bio?: string;
  interests?: string[];
  languages?: string[];
  city?: string;
  relationship_intention?: string | null;
  photos_count?: number;
  tone?: AiTone;
}): Promise<ProfileAssistResponse> {
  return apiJson<ProfileAssistResponse>("/api/ai/profile-assist", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function checkPhotoQuality(base64Data: string): Promise<PhotoQualityResult> {
  return apiJson<PhotoQualityResult>("/api/ai/photo-quality", {
    method: "POST",
    body: JSON.stringify({ data: base64Data }),
  });
}
