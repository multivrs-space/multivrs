-- What some providers need besides an id and a secret, such as Microsoft's
-- tenant or Apple's team. Nothing secret goes here.
ALTER TABLE app_oauth_providers ADD COLUMN options JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Apple says someone's name once, beside the code rather than in the token.
ALTER TABLE oauth_states ADD COLUMN name TEXT;

-- Someone a provider vouched for without an email address we can trust. They
-- prove one with a code, and only then get an account.
CREATE TABLE pending_profiles (
    token_hash BYTEA PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    provider   TEXT NOT NULL,
    subject    TEXT NOT NULL,
    email      TEXT,
    name       TEXT,
    image_url  TEXT,
    return_to  TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
