-- Private photos: one album per member, opened to one match at a time by the owner.
CREATE TABLE private_photos (
  id uuid PRIMARY KEY,
  owner_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  content_type text NOT NULL,
  data bytea NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 0 AND bytes <= 5242880),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Set when the owner deletes a photo that still has an open report: hidden from everyone, kept as evidence.
  deleted_at timestamptz
);
CREATE INDEX private_photos_owner_idx ON private_photos (owner_id, created_at);

CREATE TABLE private_photo_shares (
  match_id varchar(255) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  owner_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, owner_id)
);
CREATE INDEX private_photo_shares_owner_idx ON private_photo_shares (owner_id);

ALTER TABLE user_reports ADD COLUMN private_photo_id uuid;
CREATE INDEX user_reports_private_photo_idx ON user_reports (private_photo_id) WHERE private_photo_id IS NOT NULL;
