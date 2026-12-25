CREATE TABLE demo_rooms (
  id uuid PRIMARY KEY,
  host_persona text NOT NULL CHECK (host_persona IN ('alex', 'elena')),
  invite_digest text UNIQUE,
  expires_at timestamptz NOT NULL
);

CREATE INDEX demo_rooms_expiry_idx ON demo_rooms (expires_at);

ALTER TABLE profiles
  ADD COLUMN demo_room_id uuid REFERENCES demo_rooms(id) ON DELETE CASCADE,
  ADD COLUMN demo_persona text CHECK (demo_persona IN ('alex', 'elena')),
  ADD CHECK (demo_room_id IS NULL OR is_demo);

CREATE INDEX profiles_demo_room_idx ON profiles (demo_room_id);

ALTER TABLE user_reports
  ADD COLUMN demo_room_id uuid REFERENCES demo_rooms(id) ON DELETE CASCADE;
CREATE INDEX user_reports_demo_room_idx ON user_reports (demo_room_id);
