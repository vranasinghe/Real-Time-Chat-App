-- 022: how many AI requests were made each day (UTC). ADDITIVE ONLY.
-- scope is 'app' or 'member:<profile id>'. There is no reference to profiles on purpose: removing an
-- account or resetting a demo room must not give the app-wide allowance back.

CREATE TABLE ai_usage (
  scope text NOT NULL,
  day date NOT NULL,
  used integer NOT NULL,
  PRIMARY KEY (scope, day)
);
