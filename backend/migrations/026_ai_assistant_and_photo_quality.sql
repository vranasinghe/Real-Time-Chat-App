-- 026: UPG-06 AI communication & profile assistant aggregate telemetry + deterministic photo deduplication.
-- ADDITIVE ONLY: zero destructive DDL; zero private message text, prompts, or transcripts stored.
--
-- Privacy invariants:
--   - `ai_usage_events` stores ONLY aggregate operational counters (capability, provider, mode,
--     status, latency_ms, char counts, estimated_cost_usd) — never user prompts, bios, messages,
--     or generated outputs.
--   - `images.sha256` stores only a SHA-256 digest of uploaded profile photo bytes to detect
--     duplicate uploads deterministically within the owner's own photos.

CREATE TABLE IF NOT EXISTS ai_usage_events (
  id BIGSERIAL PRIMARY KEY,
  user_id VARCHAR(255) REFERENCES profiles(id) ON DELETE SET NULL,
  capability VARCHAR(48) NOT NULL CHECK (
    capability IN (
      'conversation_starters',
      'smart_replies',
      'rewrite',
      'translate',
      'profile_assist',
      'photo_quality'
    )
  ),
  provider VARCHAR(64) NOT NULL,
  mode VARCHAR(32) NOT NULL CHECK (mode IN ('rule_based', 'external_llm', 'deterministic', 'local_phrasebook')),
  status VARCHAR(32) NOT NULL CHECK (
    status IN ('ok', 'blocked_injection', 'consent_required', 'quota_exceeded', 'timeout', 'error', 'disabled', 'unsupported')
  ),
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  input_chars INTEGER NOT NULL DEFAULT 0 CHECK (input_chars >= 0),
  output_chars INTEGER NOT NULL DEFAULT 0 CHECK (output_chars >= 0),
  estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_time ON ai_usage_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_capability_time ON ai_usage_events(capability, created_at DESC);

ALTER TABLE images ADD COLUMN IF NOT EXISTS sha256 VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_images_owner_sha256 ON images(owner_id, sha256) WHERE sha256 IS NOT NULL;
