-- 022: UPG-02 recommendation engine configuration metadata & justified discovery indexes.
-- ADDITIVE ONLY: zero destructive DDL, zero duplication of profiles/interests/swipes.
--
-- Recovery: all objects are additive indexes and a metadata config table; rolling back
-- application code continues working cleanly with zero schema rollback.

CREATE TABLE IF NOT EXISTS recommendation_config (
  version VARCHAR(32) PRIMARY KEY,
  weights JSONB NOT NULL,
  reciprocal_method VARCHAR(32) NOT NULL CHECK (reciprocal_method IN ('geometric', 'arithmetic', 'minimum')),
  online_bonus_max NUMERIC(4, 3) NOT NULL CHECK (online_bonus_max >= 0 AND online_bonus_max <= 0.15),
  diversity_jitter_max NUMERIC(4, 3) NOT NULL CHECK (diversity_jitter_max >= 0 AND diversity_jitter_max <= 0.10),
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
);

INSERT INTO recommendation_config (version, weights, reciprocal_method, online_bonus_max, diversity_jitter_max, active)
VALUES (
  'content-v1',
  '{"interests":0.40,"relationship_intention":0.20,"languages":0.15,"preference_alignment":0.25}'::jsonb,
  'geometric',
  0.030,
  0.020,
  true
)
ON CONFLICT (version) DO NOTHING;

-- Justified discovery candidate generation indexes
CREATE INDEX IF NOT EXISTS idx_profiles_discovery_eligible
  ON profiles(gender, looking_for, created_at DESC)
  WHERE status = 'active' AND deactivated_at IS NULL AND profile_completed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_city_lower
  ON profiles(lower(city))
  WHERE city IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_languages_gin
  ON profiles USING GIN (languages);

CREATE INDEX IF NOT EXISTS idx_profiles_intention
  ON profiles(relationship_intention)
  WHERE relationship_intention IS NOT NULL;

-- Reverse lookup index for bidirectional user_blocks checks in discovery/matching
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_blocker
  ON user_blocks(blocked_id, blocker_id);
