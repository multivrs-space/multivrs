-- Addresses an app wants told about its users and sessions.
CREATE TABLE webhook_endpoints (
    id         TEXT PRIMARY KEY,
    app_id     TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    -- Empty means every event, including ones added later.
    events     TEXT[] NOT NULL DEFAULT '{}',
    secret_enc BYTEA NOT NULL,
    enabled    BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX webhook_endpoints_app ON webhook_endpoints (app_id);

-- One event for one endpoint. Written with the change that caused it, so an
-- event is never lost and never sent for something that didn't happen.
CREATE TABLE webhook_deliveries (
    id              TEXT PRIMARY KEY DEFAULT 'evt_' || replace(gen_random_uuid()::text, '-', ''),
    endpoint_id     TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
    event           TEXT NOT NULL,
    data            JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts        INTEGER NOT NULL DEFAULT 0,
    -- Null once it arrived or we gave up.
    next_attempt_at TIMESTAMPTZ DEFAULT now(),
    delivered_at    TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    last_status     INTEGER,
    last_error      TEXT
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (endpoint_id, next_attempt_at)
    WHERE next_attempt_at IS NOT NULL;
CREATE INDEX webhook_deliveries_recent ON webhook_deliveries (endpoint_id, created_at DESC);

-- Joined to apps: while a whole app is being deleted there is nobody to tell.
CREATE FUNCTION enqueue_webhook(p_app TEXT, p_event TEXT, p_data JSONB) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO webhook_deliveries (endpoint_id, event, data)
    SELECT e.id, p_event, p_data
    FROM webhook_endpoints e JOIN apps a ON a.id = e.app_id
    WHERE e.app_id = p_app AND e.enabled AND (e.events = '{}' OR p_event = ANY (e.events));
$$;

CREATE FUNCTION webhook_user(u users) RETURNS JSONB
LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id', u.id,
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

CREATE FUNCTION webhook_user_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM enqueue_webhook(NEW.app_id, 'user.created', webhook_user(NEW));
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM enqueue_webhook(OLD.app_id, 'user.deleted',
            jsonb_build_object('id', OLD.id, 'email', OLD.email, 'deleted', true));
    -- Being active or signing in also touches the row; that's no news.
    ELSIF webhook_user(NEW) - 'updated_at' IS DISTINCT FROM webhook_user(OLD) - 'updated_at' THEN
        PERFORM enqueue_webhook(NEW.app_id, 'user.updated', webhook_user(NEW));
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER users_webhook AFTER INSERT OR UPDATE OR DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION webhook_user_changed();

CREATE FUNCTION webhook_session_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM enqueue_webhook(
        NEW.app_id,
        CASE WHEN TG_OP = 'INSERT' THEN 'session.created' ELSE 'session.ended' END,
        jsonb_build_object(
            'id', NEW.id,
            'user_id', NEW.user_id,
            'ip', NEW.ip,
            'user_agent', NEW.user_agent,
            'created_at', NEW.created_at,
            'ended_at', NEW.revoked_at
        )
    );
    RETURN NULL;
END;
$$;
CREATE TRIGGER sessions_webhook_created AFTER INSERT ON sessions
    FOR EACH ROW EXECUTE FUNCTION webhook_session_changed();
CREATE TRIGGER sessions_webhook_ended AFTER UPDATE OF revoked_at ON sessions
    FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
    EXECUTE FUNCTION webhook_session_changed();
