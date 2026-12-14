-- Lists (groceries, packing, anything) and steps on an item ("Renew passport": photo, form, pay). One entries table
-- holds both: an entry belongs to exactly one list or one item. Text is encrypted like every other user text.
CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  name_enc TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('shopping', 'packing', 'todo', 'other')),
  position REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE list_entries (
  id TEXT PRIMARY KEY,
  list_id TEXT REFERENCES lists(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
  text_enc TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  position REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((list_id IS NULL) <> (item_id IS NULL))
) STRICT;
CREATE INDEX list_entries_list ON list_entries(list_id, done, position);
CREATE INDEX list_entries_item ON list_entries(item_id, position);
