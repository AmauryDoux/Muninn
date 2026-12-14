-- Household members (merge plan, phase 1). The owner stays the install's single account (settings.username); members
-- are the other people in the home. A member signs in with a username and password and sees only what is shared with
-- the household (lists marked shared today; stock, meals and spending as they are ported). Nothing personal of the
-- owner's (notes, people, facts, calendar, chat) is reachable from a member session. Additive only.
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,  -- normalized; never equal to the owner's username (checked in code)
  name_enc TEXT NOT NULL,         -- AAD members:<id>:name
  verifier TEXT NOT NULL,         -- HMAC of id + password, keyed from DATA_KEY, like the owner's
  created_at TEXT NOT NULL
) STRICT;

-- Invite links. Only a hash of the token is stored; the link is shown once to the owner. Single use, 2 days.
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  member_id TEXT,
  canceled_at TEXT
) STRICT;

-- NULL = the owner. A member's sessions go when the member is removed.
ALTER TABLE sessions ADD COLUMN member_id TEXT;
CREATE INDEX sessions_member ON sessions(member_id);

-- 1 = everyone in the household sees and edits this list.
ALTER TABLE lists ADD COLUMN shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1));
