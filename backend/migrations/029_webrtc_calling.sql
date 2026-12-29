-- UPG-09: WebRTC Audio & Video Calling metadata and server-authorized state machine.
-- Additive migration: stores minimal call signaling/history metadata only.
-- Call audio/video media is NEVER recorded or persisted on the backend.

CREATE TABLE IF NOT EXISTS calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  callee_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
  state TEXT NOT NULL CHECK (state IN (
    'CREATED',
    'RINGING',
    'ACCEPTED',
    'CONNECTING',
    'CONNECTED',
    'DECLINED',
    'CANCELLED',
    'MISSED',
    'FAILED',
    'ENDED'
  )),
  end_reason TEXT,
  accepted_device_socket_id TEXT,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ringing_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  connected_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT calls_distinct_participants CHECK (caller_id <> callee_id)
);

-- At most one active call per match at any time (prevents concurrent race invitations)
CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_active_match
  ON calls (match_id)
  WHERE state IN ('CREATED', 'RINGING', 'ACCEPTED', 'CONNECTING', 'CONNECTED');

-- Fast lookup for member call history & active-call conflict checks
CREATE INDEX IF NOT EXISTS idx_calls_caller_created
  ON calls (caller_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calls_callee_created
  ON calls (callee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calls_match_created
  ON calls (match_id, created_at DESC);

-- Fast timeout sweep for unanswered ringing / stalled connecting calls
CREATE INDEX IF NOT EXISTS idx_calls_active_sweep
  ON calls (state, created_at)
  WHERE state IN ('CREATED', 'RINGING', 'ACCEPTED', 'CONNECTING');
