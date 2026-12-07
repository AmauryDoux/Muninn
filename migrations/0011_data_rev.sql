-- One counter that moves whenever data the suggestions, the day planner and the summary read changes. Triggers bump
-- it, so every write path counts, including edits that keep no timestamp (a fact's value, a person's name or
-- relation) and paths added later. Bookkeeping columns (reminded_*, notified_start, gid_enc) do not count: a sent
-- reminder or a calendar sync that found nothing new must not look like a change.
CREATE TABLE data_rev (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL
) STRICT;
INSERT INTO data_rev (id, rev) VALUES (1, 0);

CREATE TRIGGER items_rev_insert AFTER INSERT ON items BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER items_rev_delete AFTER DELETE ON items BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER items_rev_update AFTER UPDATE OF kind, subtype, title_enc, details_enc, attrs_enc, for_person_id, requested_by_person_id, window_start, window_end, due_at, status, place_hint, recurrence, snoozed_until ON items BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;

CREATE TRIGGER facts_rev_insert AFTER INSERT ON facts BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER facts_rev_delete AFTER DELETE ON facts BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER facts_rev_update AFTER UPDATE ON facts BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;

CREATE TRIGGER people_rev_insert AFTER INSERT ON people BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER people_rev_delete AFTER DELETE ON people BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER people_rev_update AFTER UPDATE ON people BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;

CREATE TRIGGER things_rev_insert AFTER INSERT ON things BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER things_rev_delete AFTER DELETE ON things BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER things_rev_update AFTER UPDATE ON things BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;

CREATE TRIGGER calendar_events_rev_insert AFTER INSERT ON calendar_events BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER calendar_events_rev_delete AFTER DELETE ON calendar_events BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
CREATE TRIGGER calendar_events_rev_update AFTER UPDATE OF all_day, start_at, end_at, title_enc, location_enc ON calendar_events BEGIN UPDATE data_rev SET rev = rev + 1 WHERE id = 1; END;
