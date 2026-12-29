-- 023: UPG-03 recommendation interaction events, model governance registry, and drift snapshots.
-- ADDITIVE ONLY: zero destructive DDL, zero storage of private chat contents.
--
-- Separation guarantees:
--   - `data_source` explicitly isolates 'real', 'demo', and 'synthetic' records.
--   - `expires_at` enforces configurable retention windows.
--   - `ON DELETE CASCADE` + accountLifecycle purge hook honor user account deletion.

CREATE TABLE IF NOT EXISTS recommendation_events (
  id BIGSERIAL PRIMARY KEY,
  schema_version VARCHAR(16) NOT NULL DEFAULT '1',
  event_key VARCHAR(128) NOT NULL,
  actor_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  candidate_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  event_type VARCHAR(32) NOT NULL CHECK (
    event_type IN ('impression', 'like', 'pass', 'super', 'mutual_match', 'block', 'unmatch')
  ),
  recommendation_version VARCHAR(32) NOT NULL,
  rank_position INTEGER CHECK (rank_position IS NULL OR (rank_position >= 0 AND rank_position <= 500)),
  compatibility_score INTEGER CHECK (compatibility_score IS NULL OR (compatibility_score >= 0 AND compatibility_score <= 100)),
  data_source VARCHAR(16) NOT NULL DEFAULT 'real' CHECK (data_source IN ('real', 'demo', 'synthetic')),
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
  UNIQUE (actor_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_rec_events_source_created
  ON recommendation_events(data_source, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_events_actor_created
  ON recommendation_events(actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_events_candidate
  ON recommendation_events(candidate_id);

CREATE INDEX IF NOT EXISTS idx_rec_events_expires
  ON recommendation_events(expires_at);

CREATE TABLE IF NOT EXISTS recommendation_models (
  version VARCHAR(64) PRIMARY KEY,
  model_family VARCHAR(32) NOT NULL CHECK (
    model_family IN ('heuristic', 'weight_tuned', 'logistic_regression', 'ltr_pairwise', 'collaborative_filtering')
  ),
  status VARCHAR(24) NOT NULL DEFAULT 'candidate' CHECK (
    status IN ('candidate', 'approved', 'active', 'rolled_back', 'archived')
  ),
  fallback_version VARCHAR(64) NOT NULL DEFAULT 'content-v1',
  parameters JSONB NOT NULL,
  evaluation_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by VARCHAR(255),
  approved_at TIMESTAMP WITH TIME ZONE,
  promoted_at TIMESTAMP WITH TIME ZONE,
  rolled_back_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

INSERT INTO recommendation_models (version, model_family, status, fallback_version, parameters, evaluation_metadata, approved_by, approved_at, promoted_at)
VALUES (
  'content-v1',
  'heuristic',
  'active',
  'content-v1',
  '{"weights":{"interests":0.40,"relationship_intention":0.20,"languages":0.15,"preference_alignment":0.25},"reciprocal_method":"geometric","online_bonus_max":0.03,"diversity_jitter_max":0.02}'::jsonb,
  '{"real_world_verified":false,"notes":"Deterministic UPG-02 heuristic baseline; zero learned parameters."}'::jsonb,
  'system-baseline',
  NOW(),
  NOW()
)
ON CONFLICT (version) DO NOTHING;

CREATE TABLE IF NOT EXISTS recommendation_drift_snapshots (
  id BIGSERIAL PRIMARY KEY,
  model_version VARCHAR(64) NOT NULL REFERENCES recommendation_models(version),
  data_source VARCHAR(16) NOT NULL CHECK (data_source IN ('real', 'synthetic')),
  window_start TIMESTAMP WITH TIME ZONE NOT NULL,
  window_end TIMESTAMP WITH TIME ZONE NOT NULL,
  metrics JSONB NOT NULL,
  drift_detected BOOLEAN NOT NULL DEFAULT false,
  drift_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rec_drift_model_created
  ON recommendation_drift_snapshots(model_version, created_at DESC);
