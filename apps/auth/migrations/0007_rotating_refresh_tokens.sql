-- Refresh tokens handed to browsers change on every use (OAuth 2.1 for
-- public clients). A spent one is kept for a day: if it comes back, someone
-- copied it, and the session ends.
ALTER TABLE refresh_tokens
    ADD COLUMN rotates BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN used_at TIMESTAMPTZ;
