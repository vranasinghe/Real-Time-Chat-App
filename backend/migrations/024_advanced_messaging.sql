-- 024: UPG-04 advanced real-time messaging extensions (replies, reactions, edits, tombstones, pins).
-- ADDITIVE ONLY: zero destructive DDL, preserves all existing messages & E2EE envelopes.
--
-- Server-visible metadata explicitly documented in docs/upgrade/04_MESSAGING_DESIGN.md:
--   - reply_to_message_id (in-thread reference graph; message content remains E2EE)
--   - edit_version, edited_at (monotonic version bound into authenticated AAD)
--   - deleted_at, deleted_by (irreversible deletion tombstone)
--   - pinned_at, pinned_by (thread pin state)
--   - message_reactions.emoji (curated emoji allowlist per (message_id, user_id))

ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edit_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_by VARCHAR(255);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_by VARCHAR(255);

CREATE TABLE IF NOT EXISTS message_reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  match_id VARCHAR(255) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  emoji VARCHAR(16) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_message_reactions_match
  ON message_reactions(match_id, message_id);

CREATE INDEX IF NOT EXISTS idx_messages_match_pinned
  ON messages(match_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_reply_to
  ON messages(reply_to_message_id)
  WHERE reply_to_message_id IS NOT NULL;
