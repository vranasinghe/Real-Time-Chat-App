ALTER TABLE matches ADD COLUMN ended_at timestamptz;

CREATE TABLE user_blocks (
  blocker_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  blocked_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE TABLE user_reports (
  id uuid PRIMARY KEY,
  reporter_id varchar(255) NOT NULL,
  reported_id varchar(255) NOT NULL,
  match_id varchar(255),
  message_id integer,
  reason text NOT NULL CHECK (reason IN ('harassment', 'scam', 'impersonation', 'inappropriate', 'underage', 'other')),
  details text NOT NULL CHECK (length(details) <= 1000),
  evidence jsonb NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);

CREATE INDEX user_reports_reporter_created_idx ON user_reports (reporter_id, created_at DESC);
CREATE INDEX user_reports_pending_idx ON user_reports (is_demo, created_at) WHERE reviewed_at IS NULL;
