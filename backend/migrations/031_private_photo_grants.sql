-- Per-photo private sharing with optional view-once and expiry grants.
-- Additive and backward-compatible with whole-album `private_photo_shares`.

CREATE TABLE IF NOT EXISTS private_photo_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id varchar(255) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  photo_id uuid NOT NULL REFERENCES private_photos(id) ON DELETE CASCADE,
  owner_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  view_once boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  viewed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, photo_id)
);

CREATE INDEX IF NOT EXISTS private_photo_grants_match_active_idx
  ON private_photo_grants (match_id, owner_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS private_photo_grants_photo_active_idx
  ON private_photo_grants (photo_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS private_photo_grants_expires_idx
  ON private_photo_grants (expires_at)
  WHERE expires_at IS NOT NULL AND revoked_at IS NULL;
