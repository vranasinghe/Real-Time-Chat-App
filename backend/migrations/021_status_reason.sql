-- 021: what a suspended or banned member is told. ADDITIVE ONLY.
-- A choice from a fixed list, never the staff note: a note can name the person who reported them.
-- NULL: no restriction, or one from before this column. The wording is in backend/eligibility.js.

ALTER TABLE profiles ADD COLUMN status_reason text
  CHECK (status_reason IN ('harassment', 'scam', 'impersonation', 'inappropriate', 'underage', 'other'));
