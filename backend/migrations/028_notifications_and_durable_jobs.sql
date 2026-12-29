-- 028: UPG-08 persistent notifications, multi-device push registrations, server-backed
-- notification preferences, transactional notification outbox, traceable delivery attempts,
-- and durable background job execution log.
-- ADDITIVE ONLY: zero destructive DDL; E2EE-safe generic payloads only (zero plaintext message
-- bodies, attachment keys, or private photos stored in notifications or outbox).

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  type VARCHAR(40) NOT NULL CHECK (
    type IN (
      'new_message',
      'new_match',
      'new_like',
      'incoming_call',
      'missed_call',
      'private_photo_share',
      'security_alert',
      'moderation_update'
    )
  ),
  title VARCHAR(160) NOT NULL,
  body VARCHAR(300) NOT NULL,
  deep_link VARCHAR(300) NOT NULL DEFAULT '/notifications',
  actor_id VARCHAR(255),
  entity_id VARCHAR(255),
  dedupe_key VARCHAR(255) UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS push_devices (
  id UUID PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform VARCHAR(16) NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  provider VARCHAR(24) NOT NULL CHECK (provider IN ('expo', 'web_push')),
  push_token TEXT NOT NULL,
  subscription JSONB,
  device_label VARCHAR(120),
  disabled_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, provider, push_token)
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user_active ON push_devices(user_id) WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id VARCHAR(255) PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  new_message BOOLEAN NOT NULL DEFAULT TRUE,
  new_match BOOLEAN NOT NULL DEFAULT TRUE,
  new_like BOOLEAN NOT NULL DEFAULT TRUE,
  calls BOOLEAN NOT NULL DEFAULT TRUE,
  private_photo_share BOOLEAN NOT NULL DEFAULT TRUE,
  security_alert BOOLEAN NOT NULL DEFAULT TRUE,
  moderation_update BOOLEAN NOT NULL DEFAULT TRUE,
  push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  web_push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  quiet_mode BOOLEAN NOT NULL DEFAULT FALSE,
  show_previews BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id UUID PRIMARY KEY,
  notification_id UUID NOT NULL UNIQUE REFERENCES notifications(id) ON DELETE CASCADE,
  user_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  event_type VARCHAR(40) NOT NULL,
  dedupe_key VARCHAR(255) UNIQUE,
  payload JSONB NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'delivered', 'dead_letter', 'skipped')
  ),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1 AND max_attempts <= 20),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by VARCHAR(120),
  locked_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_due ON notification_outbox(status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id BIGSERIAL PRIMARY KEY,
  outbox_id UUID NOT NULL REFERENCES notification_outbox(id) ON DELETE CASCADE,
  notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  device_id UUID REFERENCES push_devices(id) ON DELETE SET NULL,
  provider VARCHAR(24) NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  status VARCHAR(24) NOT NULL CHECK (
    status IN ('sent', 'retryable_error', 'permanent_error', 'invalid_token', 'skipped')
  ),
  provider_receipt_id VARCHAR(255),
  error_code VARCHAR(64),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delivery_attempts_outbox ON notification_delivery_attempts(outbox_id, id DESC);

CREATE TABLE IF NOT EXISTS background_job_runs (
  id BIGSERIAL PRIMARY KEY,
  job_name VARCHAR(64) NOT NULL,
  worker_id VARCHAR(120) NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN ('running', 'ok', 'error')),
  processed_count INTEGER NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_background_job_runs_name_time ON background_job_runs(job_name, started_at DESC);
