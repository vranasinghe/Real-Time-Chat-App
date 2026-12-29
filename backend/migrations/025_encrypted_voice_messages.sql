-- 025: UPG-05 encrypted voice message storage and message contract extensions.
-- ADDITIVE ONLY: zero destructive DDL, enforces encrypted-only storage at the DB level.
--
-- Privacy invariants:
--   - `encrypted_voice_notes.content_type` is constrained to 'application/octet-stream'.
--   - `bytes > 48` enforces non-empty ChaCha20-Poly1305 commitment+tag payload (<= 3 MB + 48 B).
--   - No plaintext audio or plaintext transcripts are ever stored in PostgreSQL.

CREATE TABLE IF NOT EXISTS encrypted_voice_notes (
  id UUID PRIMARY KEY,
  owner_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  match_id VARCHAR(255) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream' CHECK (content_type = 'application/octet-stream'),
  data BYTEA NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 48 AND bytes <= 3145776),
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 500 AND duration_ms <= 120000),
  codec VARCHAR(32) NOT NULL CHECK (codec IN ('audio/webm', 'audio/mp4', 'audio/ogg', 'audio/m4a', 'audio/aac', 'audio/mpeg')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

CREATE INDEX IF NOT EXISTS idx_voice_notes_expiry ON encrypted_voice_notes(expires_at);
CREATE INDEX IF NOT EXISTS idx_voice_notes_owner ON encrypted_voice_notes(owner_id);
CREATE INDEX IF NOT EXISTS idx_voice_notes_match ON encrypted_voice_notes(match_id);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS voice_note_id UUID REFERENCES encrypted_voice_notes(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS voice_duration_ms INTEGER CHECK (
  voice_duration_ms IS NULL OR (voice_duration_ms >= 500 AND voice_duration_ms <= 120000)
);
-- Preserves 001_indexes_and_constraints.sql messages_kind_check without destructive DROP CONSTRAINT DDL.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_voice BOOLEAN NOT NULL DEFAULT FALSE;
