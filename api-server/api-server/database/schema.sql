CREATE TABLE IF NOT EXISTS participants (
  id uuid PRIMARY KEY,
  username varchar(24) NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT participants_username_format
    CHECK (username ~ '^[A-Za-z0-9_]{3,24}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS participants_username_lower_unique
  ON participants (lower(username));

CREATE TABLE IF NOT EXISTS sessions (
  token_hash char(64) PRIMARY KEY,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_expiration_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_hash char(64) PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts >= 0)
);

CREATE TABLE IF NOT EXISTS parties (
  id uuid PRIMARY KEY,
  name varchar(64) NOT NULL,
  join_code varchar(12) NOT NULL UNIQUE,
  member_limit integer,
  organizer_id uuid NOT NULL REFERENCES participants(id),
  status varchar(10) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'drawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  drawn_at timestamptz,
  CONSTRAINT parties_member_limit_range
    CHECK (member_limit IS NULL OR member_limit BETWEEN 2 AND 100)
);

CREATE INDEX IF NOT EXISTS parties_created_at_idx ON parties (created_at DESC);

CREATE TABLE IF NOT EXISTS party_members (
  party_id uuid NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, participant_id)
);

CREATE INDEX IF NOT EXISTS party_members_participant_idx
  ON party_members (participant_id);

CREATE TABLE IF NOT EXISTS wishlist_items (
  id uuid PRIMARY KEY,
  party_id uuid NOT NULL,
  participant_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 2),
  title varchar(120) NOT NULL,
  url varchar(2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wishlist_items_member_fk
    FOREIGN KEY (party_id, participant_id)
    REFERENCES party_members (party_id, participant_id) ON DELETE CASCADE,
  CONSTRAINT wishlist_items_position_unique
    UNIQUE (party_id, participant_id, position)
);

CREATE INDEX IF NOT EXISTS wishlist_items_party_idx
  ON wishlist_items (party_id, participant_id);

CREATE TABLE IF NOT EXISTS assignments (
  party_id uuid NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  giver_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (party_id, giver_id),
  CONSTRAINT assignments_giver_fk
    FOREIGN KEY (party_id, giver_id)
    REFERENCES party_members (party_id, participant_id) ON DELETE CASCADE,
  CONSTRAINT assignments_recipient_fk
    FOREIGN KEY (party_id, recipient_id)
    REFERENCES party_members (party_id, participant_id) ON DELETE CASCADE,
  CONSTRAINT assignments_no_self CHECK (giver_id <> recipient_id),
  CONSTRAINT assignments_one_gift_per_recipient UNIQUE (party_id, recipient_id)
);
