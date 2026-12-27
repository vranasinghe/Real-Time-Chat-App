-- End-to-end encrypted messages. The server holds public keys and a locked backup, never a private key.
CREATE TABLE encryption_keys (
  id bigserial PRIMARY KEY,
  user_id varchar(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  public_key text NOT NULL CHECK (public_key ~ '^[A-Za-z0-9_-]{43}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The newest row is the member's current key. Older ones stay, so older messages can still be opened.
  UNIQUE (user_id, public_key)
);

CREATE TABLE encryption_backups (
  user_id varchar(255) PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  -- The member's private keys, encrypted on their device with a recovery code the server never sees.
  backup text NOT NULL CHECK (length(backup) <= 20000),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- true: the text is an envelope only the two members can open.
ALTER TABLE messages ADD COLUMN encrypted boolean NOT NULL DEFAULT false;
ALTER TABLE swipes ADD COLUMN encrypted boolean NOT NULL DEFAULT false;
