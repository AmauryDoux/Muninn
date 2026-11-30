-- One ongoing conversation with the assistant. Additive only.
-- Text and metadata are encrypted like the rest (AAD chat_messages:<id>:text / :meta).
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,                 -- ULID, so ORDER BY id is send order
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  text_enc TEXT NOT NULL,
  meta_enc TEXT,                       -- assistant: actions, reasons, disclaimer, cited item ids
  client_id TEXT UNIQUE,               -- user: idempotency key, so a resend after a lost response is harmless
  -- 1 when this turn read text written by other people (calendar events). While such a turn is in the recent window,
  -- write tools only propose and the user confirms with a tap.
  untrusted INTEGER NOT NULL DEFAULT 0,
  summarized INTEGER NOT NULL DEFAULT 0, -- folded into the running summary
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX chat_messages_summarized ON chat_messages(summarized, id);

-- What the assistant did (or proposed) during a turn, so it can be confirmed, undone and audited.
CREATE TABLE chat_actions (
  id TEXT PRIMARY KEY,
  message_id TEXT,                     -- the user message of the turn
  tool TEXT NOT NULL,                  -- save_note | update_item | remember
  args_enc TEXT NOT NULL,              -- the tool input, encrypted (AAD chat_actions:<id>:args)
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'undone', 'dismissed', 'failed')),
  result_json TEXT,                    -- ids only (item_id, capture_id, fact_id, prev fact ids), never content
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX chat_actions_status ON chat_actions(status, created_at);
