-- The app's own id for someone, from before they came here.
ALTER TABLE users ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX users_app_external ON users (app_id, external_id) WHERE external_id IS NOT NULL;

CREATE OR REPLACE FUNCTION webhook_user(u users) RETURNS JSONB
LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id', u.id,
        'external_id', u.external_id,
        'email', u.email,
        'email_verified', u.email_verified,
        'username', u.username,
        'name', u.name,
        'image_url', u.image_url,
        'public_metadata', u.public_metadata,
        'private_metadata', u.private_metadata,
        'unsafe_metadata', u.unsafe_metadata,
        'banned', u.banned,
        'created_at', u.created_at,
        'updated_at', u.updated_at
    );
$$;

-- Bringing people over isn't news to the app that sent them. Set for one
-- transaction at a time, by the import.
CREATE OR REPLACE FUNCTION enqueue_webhook(p_app TEXT, p_event TEXT, p_data JSONB) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO webhook_deliveries (endpoint_id, event, data)
    SELECT e.id, p_event, p_data
    FROM webhook_endpoints e JOIN apps a ON a.id = e.app_id
    WHERE e.app_id = p_app AND e.enabled AND (e.events = '{}' OR p_event = ANY (e.events))
      AND current_setting('multivrs.importing', true) IS DISTINCT FROM 'on';
$$;

-- The app's own server, asked before someone signs up or in.
CREATE TABLE hooks (
    app_id        TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('sign_up', 'sign_in')),
    url           TEXT NOT NULL,
    secret_enc    BYTEA NOT NULL,
    enabled       BOOLEAN NOT NULL DEFAULT true,
    -- What to do when it can't be reached.
    let_in        BOOLEAN NOT NULL DEFAULT false,
    last_error    TEXT,
    last_error_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, kind)
);

-- Where an app's activity log is copied to, and how far that's got.
CREATE TABLE log_streams (
    app_id          TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
    url             TEXT NOT NULL,
    -- For a service that wants a key of its own.
    authorization_enc BYTEA,
    secret_enc      BYTEA NOT NULL,
    enabled         BOOLEAN NOT NULL DEFAULT true,
    sent_to         BIGINT NOT NULL,
    failures        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_sent_at    TIMESTAMPTZ,
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
