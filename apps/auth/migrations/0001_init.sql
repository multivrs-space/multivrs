-- Multivrs Auth: every row belongs to one Auth app, and every query filters
-- by app_id. Ids are prefixed text so they read well in logs and APIs.

CREATE TABLE apps (
    id            TEXT PRIMARY KEY,
    slug          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    owner_account TEXT NOT NULL,
    settings      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Publishable keys identify an app in browsers; secret keys authenticate its
-- servers. Only hashes are stored; the hint is the last few characters.
CREATE TABLE app_keys (
    id         TEXT PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('publishable', 'secret')),
    key_hash   BYTEA NOT NULL UNIQUE,
    hint       TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);
CREATE INDEX app_keys_app ON app_keys (app_id);

-- OAuth client credentials for social providers, secret encrypted.
CREATE TABLE app_oauth_providers (
    app_id            TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    provider          TEXT NOT NULL,
    client_id         TEXT NOT NULL,
    client_secret_enc BYTEA NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, provider)
);

-- ES256 signing keys. "next" is published before it signs anything,
-- "retiring" stays published until tokens signed with it have expired.
CREATE TABLE signing_keys (
    kid             TEXT PRIMARY KEY,
    app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    state           TEXT NOT NULL CHECK (state IN ('next', 'current', 'retiring')),
    public_jwk      JSONB NOT NULL,
    private_key_enc BYTEA NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    retired_at      TIMESTAMPTZ
);
CREATE INDEX signing_keys_app ON signing_keys (app_id, state);
CREATE UNIQUE INDEX signing_keys_one_current ON signing_keys (app_id) WHERE state = 'current';
CREATE UNIQUE INDEX signing_keys_one_next ON signing_keys (app_id) WHERE state = 'next';

CREATE TABLE users (
    id               TEXT PRIMARY KEY,
    app_id           TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    email            TEXT,
    email_verified   BOOLEAN NOT NULL DEFAULT false,
    name             TEXT,
    image_url        TEXT,
    public_metadata  JSONB NOT NULL DEFAULT '{}'::jsonb,
    private_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    unsafe_metadata  JSONB NOT NULL DEFAULT '{}'::jsonb,
    banned           BOOLEAN NOT NULL DEFAULT false,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_active_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX users_app_email ON users (app_id, lower(email)) WHERE email IS NOT NULL;
CREATE INDEX users_app_created ON users (app_id, created_at DESC);

-- Every way a user can sign in: a password, or an account at a provider.
CREATE TABLE identities (
    id               TEXT PRIMARY KEY,
    app_id           TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind             TEXT NOT NULL,
    provider_subject TEXT,
    email            TEXT,
    secret           TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX identities_provider ON identities (app_id, kind, provider_subject) WHERE provider_subject IS NOT NULL;
CREATE UNIQUE INDEX identities_one_password ON identities (user_id) WHERE kind = 'password';
CREATE INDEX identities_user ON identities (user_id);

-- A signed-in browser on the Auth domain. The cookie holds a random token;
-- only its hash is stored.
CREATE TABLE sessions (
    id             TEXT PRIMARY KEY,
    app_id         TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash     BYTEA NOT NULL UNIQUE,
    user_agent     TEXT,
    ip             TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at     TIMESTAMPTZ NOT NULL,
    max_expires_at TIMESTAMPTZ NOT NULL,
    revoked_at     TIMESTAMPTZ
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Refresh tokens an app's server holds for a session after a code exchange.
CREATE TABLE refresh_tokens (
    token_hash BYTEA PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_session ON refresh_tokens (session_id);

-- One-time authorization codes (OAuth 2.1 with PKCE), valid for a minute.
CREATE TABLE authorization_codes (
    code_hash      BYTEA PRIMARY KEY,
    app_id         TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT,
    scope          TEXT NOT NULL DEFAULT '',
    nonce          TEXT,
    expires_at     TIMESTAMPTZ NOT NULL,
    used_at        TIMESTAMPTZ
);

-- Email codes for sign-in, verification and password reset.
CREATE TABLE verifications (
    id          TEXT PRIMARY KEY,
    app_id      TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    purpose     TEXT NOT NULL,
    target      TEXT NOT NULL,
    code_hash   BYTEA NOT NULL,
    tries       INTEGER NOT NULL DEFAULT 0,
    data        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ
);
CREATE INDEX verifications_target ON verifications (app_id, purpose, lower(target), created_at DESC);

-- In-flight social sign-ins, keyed by the hash of the state parameter.
CREATE TABLE oauth_states (
    state_hash    BYTEA PRIMARY KEY,
    app_id        TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    return_to     TEXT NOT NULL,
    link_user_id  TEXT,
    expires_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE audit_log (
    id         BIGSERIAL PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id    TEXT,
    action     TEXT NOT NULL,
    ip         TEXT,
    user_agent TEXT,
    data       JSONB NOT NULL DEFAULT '{}'::jsonb,
    at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_app ON audit_log (app_id, at DESC);
