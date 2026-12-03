-- Acting in Google Calendar (additive). can_write: the account granted calendar.events (add and move events).
-- gid_enc: Google's event id, encrypted, so an event Muninn shows can be moved. Filled in by the next sync.
ALTER TABLE google_accounts ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0;
ALTER TABLE calendar_events ADD COLUMN gid_enc TEXT;
-- Makes the next sync walk every event once, so existing rows get gid_enc.
UPDATE google_calendars SET events_hash = NULL;
