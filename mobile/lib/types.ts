// Shared data shapes (mirror the backend API). Used by the store, screens and components.

export type MessageStatus = "pending" | "sending" | "sent" | "failed";

export interface MessageReaction {
  user_id: string;
  emoji: string;
  updated_at?: string;
}

export interface PrivacySettings {
  show_online_status: boolean;
  show_city: boolean;
  discoverable: boolean;
  read_receipts: boolean;
  recommendation_personalization?: boolean;
  stories_matches_only?: boolean;
  allow_calls?: boolean;
  call_relay_only?: boolean;
}

export interface VerificationSummary {
  email_verified: boolean;
  identity_status: "unverified" | "pending" | "verified" | "failed";
  age_assurance_status: "self_declared" | "pending" | "verified" | "failed";
  identity_verified_at: string | null;
  age_assured_at: string | null;
  provider_configured: boolean;
  verified_badge_eligible: boolean;
  self_declared_age_only: boolean;
}

export interface Profile {
  id: string;
  email?: string;
  name: string;
  birthdate?: string;
  age?: number;
  city?: string | null;
  languages?: string[];
  gender: string;
  looking_for: string;
  bio: string;
  height_cm: number;
  interests: string[];
  photos: string[];
  is_online: boolean;
  is_demo?: boolean;
  /** As stored: "elena" means Alex's partner, who may be Ivy. LiveDemoRoom.persona has the real one. */
  demo_persona?: "alex" | "elena" | null;
  demo_expires_at?: string;
  match_percent?: number;
  compatibility_score?: number;
  shared_interests?: string[];
  recommendation_reasons?: string[];
  recommendation_version?: string;
  /** Read it with readNote (lib/e2ee): it is locked when swipe_message_encrypted is true. */
  swipe_message?: string;
  swipe_message_encrypted?: boolean | null;
  /** For encrypted messages, oldest first; the last one is current. */
  public_keys?: string[];
  // Account state, as computed by the server for the signed-in member (never trust the client's own idea of it)
  status?: string;
  deactivated?: boolean;
  email_verified?: boolean;
  profile_completed_at?: string | null;
  relationship_intention?: string | null;
  privacy_settings?: PrivacySettings;
  verification?: VerificationSummary;
  eligibility?: Eligibility;
}

/** Whether dating features are open for this member, with the reasons when they are not. */
export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

export interface Swipe {
  id: string;
  swiper_id: string;
  swipee_id: string;
  direction: "like" | "pass" | "super";
  created_at: string;
}

export interface Match {
  id: string;
  user_a: string;
  user_b: string;
  created_at: string;
  expires_at: string;
  other_user?: Profile; // Populated dynamically
  // From GET /api/matches/conversations
  last_message?: Message | null;
  unread_count?: number;
  other_last_read_message_id?: number;
}

export interface Message {
  // Server messages have a numeric id; messages not yet confirmed use "local-<client_id>"
  id: string | number;
  client_id?: string | null;
  match_id: string;
  sender_id: string;
  /** Read it with readMessage (lib/e2ee): it is locked when `encrypted` is true. */
  body: string;
  encrypted?: boolean;
  /** The upload behind a photo message */
  media_id?: string | null;
  /** The encrypted upload behind a voice message */
  voice_note_id?: string | null;
  voice_duration_ms?: number | null;
  kind: "text" | "image" | "voice" | "location";
  created_at: string;
  status?: MessageStatus; // Only set on the sender's device
  expires_at?: string | null;
  reply_to_message_id?: number | null;
  edited_at?: string | null;
  edit_version?: number;
  deleted_at?: string | null;
  deleted_by?: string | null;
  pinned_at?: string | null;
  pinned_by?: string | null;
  reactions?: MessageReaction[];
}

export interface LiveDemoPersona {
  key: string;
  name: string;
  photo: string;
  bio: string;
}

export interface LiveDemoStatus {
  enabled: boolean;
  personas: LiveDemoPersona[];
  webOrigin?: string | null;
}

export interface LiveDemoRoom {
  persona: "alex" | "elena" | "ivy";
  isHost: boolean;
  matchId: string;
  expiresAt: string;
}

export interface ThreadState {
  loaded: boolean;
  loading: boolean;
  hasMore: boolean;
}

export interface Story {
  id: string;
  user_id: string;
  user_name: string;
  user_avatar: string;
  media_url: string;
  media_type: "image" | "video";
  created_at: string;
  expires_at?: string;
}
