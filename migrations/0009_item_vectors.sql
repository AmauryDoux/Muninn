-- Search vectors for items that have no note behind them: made from a Life form, or by a trigger. Notes keep theirs
-- in capture_vectors. Rebuilt by the cron from the item's current text, so not backed up. Additive only.
CREATE TABLE item_vectors (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,     -- the item's created_at, for "what did I add last month"
  vec BLOB NOT NULL             -- Float32Array, little-endian
) STRICT;
CREATE INDEX item_vectors_created ON item_vectors(created_at);
