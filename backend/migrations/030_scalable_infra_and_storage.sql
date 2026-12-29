-- UPG-10: Scalable Backend, Staged Object Storage Metadata, Media Access Auditing,
-- and Evidence-Based Query Indexes.
-- Strictly additive migration: existing PostgreSQL BYTEA columns and rows are preserved intact.

-- 1. Staged object storage columns (default 'postgres' preserves 100% backward compatibility)
ALTER TABLE images
  ADD COLUMN IF NOT EXISTS storage_driver TEXT NOT NULL DEFAULT 'postgres'
    CHECK (storage_driver IN ('postgres', 'local_fs', 's3')),
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS storage_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS storage_migrated_at TIMESTAMPTZ;

ALTER TABLE ephemeral_media
  ADD COLUMN IF NOT EXISTS storage_driver TEXT NOT NULL DEFAULT 'postgres'
    CHECK (storage_driver IN ('postgres', 'local_fs', 's3')),
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS storage_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS storage_migrated_at TIMESTAMPTZ;

ALTER TABLE private_photos
  ADD COLUMN IF NOT EXISTS storage_driver TEXT NOT NULL DEFAULT 'postgres'
    CHECK (storage_driver IN ('postgres', 'local_fs', 's3')),
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS storage_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS storage_migrated_at TIMESTAMPTZ;

ALTER TABLE encrypted_voice_notes
  ADD COLUMN IF NOT EXISTS storage_driver TEXT NOT NULL DEFAULT 'postgres'
    CHECK (storage_driver IN ('postgres', 'local_fs', 's3')),
  ADD COLUMN IF NOT EXISTS storage_key TEXT,
  ADD COLUMN IF NOT EXISTS storage_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS storage_migrated_at TIMESTAMPTZ;

-- 2. Privacy-safe private media access audit trail (never logs encryption keys or signed URLs)
CREATE TABLE IF NOT EXISTS media_access_audit (
  id BIGSERIAL PRIMARY KEY,
  media_table TEXT NOT NULL CHECK (media_table IN ('ephemeral_media', 'private_photos', 'encrypted_voice_notes')),
  media_id UUID NOT NULL,
  viewer_id TEXT NOT NULL,
  storage_driver TEXT NOT NULL,
  served_via TEXT NOT NULL CHECK (served_via IN ('proxy', 'signed_url', 'fallback_bytea')),
  accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_access_audit_media
  ON media_access_audit (media_table, media_id, accessed_at DESC);

CREATE INDEX IF NOT EXISTS idx_media_access_audit_viewer
  ON media_access_audit (viewer_id, accessed_at DESC);

-- 3. Evidence-based query optimization indexes
-- Discovery eligible real members (avoids scanning suspended, incomplete, deactivated, or demo rows)
CREATE INDEX IF NOT EXISTS idx_profiles_discovery_eligible
  ON profiles (created_at DESC, id)
  WHERE status = 'active'
    AND profile_completed_at IS NOT NULL
    AND email_verified_at IS NOT NULL
    AND deactivated_at IS NULL
    AND is_demo = FALSE;

-- Active match lookup by either participant (conversation list & authorization checks)
CREATE INDEX IF NOT EXISTS idx_matches_active_user_a
  ON matches (user_a, created_at DESC)
  WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_matches_active_user_b
  ON matches (user_b, created_at DESC)
  WHERE ended_at IS NULL;

-- Message thread pagination & latest-message lookup per match
CREATE INDEX IF NOT EXISTS idx_messages_match_id_desc
  ON messages (match_id, id DESC);

-- Read-state lookup per user and match
CREATE INDEX IF NOT EXISTS idx_match_reads_user_match
  ON match_reads (user_id, match_id);

-- Reverse block lookup (bidirectional anti-join in discovery & messaging)
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_blocker
  ON user_blocks (blocked_id, blocker_id);

-- Open moderation report triage queue
CREATE INDEX IF NOT EXISTS idx_user_reports_open_triage
  ON user_reports (severity, created_at ASC)
  WHERE reviewed_at IS NULL;
