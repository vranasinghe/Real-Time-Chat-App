-- 027: UPG-07 behavior-based risk signals, content moderation queue, user mutes, appeals,
-- case assignment/severity/evidence retention on user_reports, and media moderation status.
-- ADDITIVE ONLY: zero destructive DDL; stores minimum required safety metadata and zero
-- unshared encrypted private chat contents.

CREATE TABLE IF NOT EXISTS safety_risk_signals (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  signal_type VARCHAR(48) NOT NULL CHECK (
    signal_type IN (
      'swipe_rate_high',
      'repeated_reports',
      'excessive_registrations',
      'rate_limit_violations',
      'unusual_invite_or_notify',
      'suspicious_public_content'
    )
  ),
  weight INTEGER NOT NULL CHECK (weight >= 1 AND weight <= 100),
  reason TEXT NOT NULL CHECK (length(reason) <= 300),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '14 days')
);

CREATE INDEX IF NOT EXISTS idx_risk_signals_user_expiry ON safety_risk_signals(user_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_risk_signals_expiry ON safety_risk_signals(expires_at);

CREATE TABLE IF NOT EXISTS content_moderation_items (
  id UUID PRIMARY KEY,
  owner_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  content_type VARCHAR(32) NOT NULL CHECK (
    content_type IN ('profile_photo', 'profile_bio', 'story_image', 'reported_evidence')
  ),
  content_ref_id VARCHAR(255),
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'quarantined', 'removed')
  ),
  severity VARCHAR(16) NOT NULL DEFAULT 'low' CHECK (
    severity IN ('low', 'medium', 'high', 'critical')
  ),
  reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID REFERENCES admin_users(id),
  reviewed_at TIMESTAMPTZ,
  review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_moderation_items_queue ON content_moderation_items(is_demo, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_moderation_items_owner ON content_moderation_items(owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_mutes (
  muter_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  muted_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind VARCHAR(16) NOT NULL DEFAULT 'mute' CHECK (kind IN ('mute', 'hide')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (muter_id, muted_id),
  CHECK (muter_id <> muted_id)
);

CREATE TABLE IF NOT EXISTS safety_appeals (
  id UUID PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  target_type VARCHAR(32) NOT NULL CHECK (target_type IN ('account_status', 'moderation_item')),
  target_id VARCHAR(255),
  reason TEXT NOT NULL CHECK (length(reason) >= 10 AND length(reason) <= 1000),
  status VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'upheld', 'overturned')),
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID REFERENCES admin_users(id),
  reviewed_at TIMESTAMPTZ,
  review_note TEXT CHECK (review_note IS NULL OR length(review_note) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_safety_appeals_queue ON safety_appeals(is_demo, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_safety_appeals_user ON safety_appeals(user_id, created_at DESC);

ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS severity VARCHAR(16) NOT NULL DEFAULT 'medium'
  CHECK (severity IN ('low', 'medium', 'high', 'critical'));
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS case_status VARCHAR(24) NOT NULL DEFAULT 'open'
  CHECK (case_status IN ('open', 'in_review', 'escalated', 'closed'));
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES admin_users(id);
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS evidence_expires_at TIMESTAMPTZ;
ALTER TABLE user_reports ADD COLUMN IF NOT EXISTS evidence_purged_at TIMESTAMPTZ;

ALTER TABLE images ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(24) NOT NULL DEFAULT 'approved'
  CHECK (moderation_status IN ('pending', 'approved', 'quarantined', 'removed'));
ALTER TABLE ephemeral_media ADD COLUMN IF NOT EXISTS moderation_status VARCHAR(24) NOT NULL DEFAULT 'approved'
  CHECK (moderation_status IN ('pending', 'approved', 'quarantined', 'removed'));
