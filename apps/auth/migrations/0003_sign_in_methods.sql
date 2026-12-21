-- Usernames, email links, two-factor and passkeys.

ALTER TABLE users ADD COLUMN username TEXT;
CREATE UNIQUE INDEX users_app_username ON users (app_id, lower(username)) WHERE username IS NOT NULL;

-- Passed a second factor, or a passkey, which is two factors at once.
ALTER TABLE sessions ADD COLUMN two_factor BOOLEAN NOT NULL DEFAULT false;

-- An emailed link is the same proof as the code beside it: using one uses up
-- both. browser_hash ties it to the browser that asked.
ALTER TABLE verifications ADD COLUMN link_hash BYTEA;
ALTER TABLE verifications ADD COLUMN browser_hash BYTEA;
CREATE UNIQUE INDEX verifications_link ON verifications (link_hash) WHERE link_hash IS NOT NULL;

-- An authenticator app. Not asked for until a first code confirms it.
CREATE TABLE totp_factors (
    user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    app_id         TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    secret_enc     BYTEA NOT NULL,
    -- The last 30-second step used, so a code never works twice.
    last_step      BIGINT NOT NULL DEFAULT 0,
    failures       INTEGER NOT NULL DEFAULT 0,
    failures_since TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_at   TIMESTAMPTZ
);

CREATE TABLE backup_codes (
    app_id    TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash BYTEA NOT NULL,
    used_at   TIMESTAMPTZ,
    PRIMARY KEY (user_id, code_hash)
);

-- A sign-in that passed its first factor and waits for the second.
CREATE TABLE pending_sign_ins (
    token_hash BYTEA PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    method     TEXT NOT NULL,
    return_to  TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE passkeys (
    id            TEXT PRIMARY KEY,
    app_id        TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id BYTEA NOT NULL,
    credential    JSONB NOT NULL,
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX passkeys_credential ON passkeys (app_id, credential_id);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Passkey checks under way; each is used once.
CREATE TABLE passkey_challenges (
    token_hash BYTEA PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    -- Set when adding a passkey, null when signing in with one.
    user_id    TEXT REFERENCES users(id) ON DELETE CASCADE,
    state      JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
