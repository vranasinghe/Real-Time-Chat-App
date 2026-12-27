-- 020: staff accounts, staff sessions and the record of what staff did. ADDITIVE ONLY.
-- Staff are not members: nothing here refers to profiles, so no member account can become staff.

CREATE TABLE admin_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('moderator', 'admin')),
  totp_secret_enc text NOT NULL,
  -- The last 30-second step whose code was used. A code works once.
  totp_last_step bigint,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_sessions (
  token_hash text PRIMARY KEY, -- SHA-256; the token itself is only in the staff member's cookie
  staff_id uuid NOT NULL REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX admin_sessions_staff_idx ON admin_sessions (staff_id);

-- target_id and report_id are plain values: the record must outlive the member and the report.
CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES admin_users(id),
  action text NOT NULL,
  target_id varchar(255),
  report_id uuid,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_staff_idx ON audit_events (staff_id, id);

CREATE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();

ALTER TABLE user_reports ADD COLUMN reviewed_by uuid REFERENCES admin_users(id);
ALTER TABLE user_reports ADD COLUMN outcome text CHECK (outcome IN ('no_action', 'action_taken'));
ALTER TABLE user_reports ADD COLUMN review_note text CHECK (length(review_note) <= 1000);
