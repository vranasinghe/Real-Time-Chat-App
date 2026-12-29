-- 021: UPG-01 security hardening, extensible verification statuses, privacy settings,
-- and account lifecycle (deactivation, scheduled deletion, audit log indexing).
-- ADDITIVE ONLY: zero destructive DDL, safe on hosted and production databases.
--
-- Recovery: every new column is nullable or has a safe default, so older application
-- code continues operating cleanly without schema rollback.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS deletion_scheduled_for TIMESTAMP WITH TIME ZONE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS privacy_settings JSONB NOT NULL
  DEFAULT '{"show_online_status":true,"show_city":true,"discoverable":true,"read_receipts":true}'::jsonb;

-- Extensible, non-conflated verification channels.
-- Self-declared adult eligibility stays enforced via birthdate + age.js; these columns
-- distinguish identity verification and age assurance from email verification.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS identity_verification_status VARCHAR(32) NOT NULL DEFAULT 'unverified';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS age_assurance_status VARCHAR(32) NOT NULL DEFAULT 'self_declared';
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS identity_verified_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS age_assured_at TIMESTAMP WITH TIME ZONE;

DO $$
BEGIN
  ALTER TABLE profiles ADD CONSTRAINT profiles_identity_verification_check
    CHECK (identity_verification_status IN ('unverified', 'pending', 'verified', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE profiles ADD CONSTRAINT profiles_age_assurance_check
    CHECK (age_assurance_status IN ('self_declared', 'pending', 'verified', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Privacy-preserving verification attempt ledger: stores only minimized attestation
-- metadata (never government ID scans or raw biometric templates).
CREATE TABLE IF NOT EXISTS verification_attempts (
  id UUID PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  kind VARCHAR(32) NOT NULL CHECK (kind IN ('identity', 'age_assurance')),
  provider VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL CHECK (status IN ('pending', 'verified', 'failed')),
  external_ref VARCHAR(255),
  failure_reason VARCHAR(200),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verification_attempts_user
  ON verification_attempts(user_id, created_at DESC);

-- Member account lifecycle event log (deactivation, deletion requests, exports,
-- policy re-acceptance, privacy changes).
CREATE TABLE IF NOT EXISTS account_lifecycle_events (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL,
  action VARCHAR(64) NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_account_lifecycle_user
  ON account_lifecycle_events(user_id, id DESC);

-- Targeted security & lifecycle lookup indexes
CREATE INDEX IF NOT EXISTS idx_profiles_deactivated
  ON profiles(deactivated_at) WHERE deactivated_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_deletion_scheduled
  ON profiles(deletion_scheduled_for) WHERE status = 'pending_deletion';
CREATE INDEX IF NOT EXISTS idx_audit_events_target
  ON audit_events(target_id, id DESC) WHERE target_id IS NOT NULL;
