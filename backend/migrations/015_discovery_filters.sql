ALTER TABLE profiles
  ADD COLUMN city varchar(80),
  ADD COLUMN languages text[] NOT NULL DEFAULT '{}';

ALTER TABLE user_preferences
  ADD COLUMN city varchar(80),
  ADD COLUMN language varchar(8),
  ADD COLUMN relationship_intention varchar(30);
