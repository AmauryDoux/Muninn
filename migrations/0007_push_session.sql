-- Which sign-in turned notifications on for a device, so signing that session out (here, from another device, or by
-- a password change) also stops the pushes. NULL for devices subscribed before this migration. Additive only.
ALTER TABLE push_subscriptions ADD COLUMN session_hash TEXT;
CREATE INDEX push_subscriptions_session ON push_subscriptions(session_hash);
