-- Provider sign-ins that finish inside the app itself, not on a page of ours.
-- `stage` says what a provider's answer is waiting for: "hosted", its address
-- on our page; "arrived", the app that sent them; "email", its address in the
-- app's own form; "connect", the person who asked to connect it.
ALTER TABLE pending_profiles
    ADD COLUMN stage TEXT NOT NULL DEFAULT 'hosted',
    ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;

-- Connecting a provider from the app, which finishes there too.
ALTER TABLE oauth_states ADD COLUMN in_app BOOLEAN NOT NULL DEFAULT false;
