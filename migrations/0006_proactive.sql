-- Proactive notifications: per-device delivery errors (so the app can say why pushes fail), tips pushed at most once,
-- and calendar event heads-ups sent once per start time. Additive only: CI applies migrations before deploying.
ALTER TABLE push_subscriptions ADD COLUMN last_error TEXT;
ALTER TABLE push_subscriptions ADD COLUMN last_error_at TEXT;
ALTER TABLE push_subscriptions ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tips ADD COLUMN pushed_at TEXT;
-- The start_at the heads-up was sent for: an event moved to a new time gets a new heads-up.
ALTER TABLE calendar_events ADD COLUMN notified_start TEXT;
