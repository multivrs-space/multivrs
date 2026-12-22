-- Groups of an app's users: teams, companies, workspaces.
CREATE TABLE organizations (
    id               TEXT PRIMARY KEY,
    app_id           TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    slug             TEXT NOT NULL,
    name             TEXT NOT NULL,
    image_url        TEXT,
    public_metadata  JSONB NOT NULL DEFAULT '{}'::jsonb,
    private_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (app_id, slug)
);
CREATE INDEX organizations_app ON organizations (app_id, created_at DESC);
CREATE INDEX organizations_creator ON organizations (created_by);

CREATE TABLE organization_members (
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX organization_members_user ON organization_members (user_id);

-- One open invitation per address and organization. Gone once answered.
CREATE TABLE organization_invitations (
    id              TEXT PRIMARY KEY,
    app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email           TEXT NOT NULL,
    role            TEXT NOT NULL,
    token_hash      BYTEA NOT NULL UNIQUE,
    invited_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
    sent_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ NOT NULL,
    UNIQUE (organization_id, email)
);
CREATE INDEX organization_invitations_email ON organization_invitations (app_id, email);

-- Which one a sign-in is working in, and the one the next sign-in starts in.
ALTER TABLE sessions ADD COLUMN organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN last_organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL;
CREATE INDEX sessions_organization ON sessions (organization_id) WHERE organization_id IS NOT NULL;
CREATE INDEX users_last_organization ON users (last_organization_id) WHERE last_organization_id IS NOT NULL;

CREATE FUNCTION webhook_organization(o organizations) RETURNS JSONB
LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'id', o.id,
        'slug', o.slug,
        'name', o.name,
        'image_url', o.image_url,
        'public_metadata', o.public_metadata,
        'private_metadata', o.private_metadata,
        'created_by', o.created_by,
        'created_at', o.created_at,
        'updated_at', o.updated_at
    );
$$;

CREATE FUNCTION webhook_organization_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM enqueue_webhook(NEW.app_id, 'organization.created', webhook_organization(NEW));
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM enqueue_webhook(OLD.app_id, 'organization.deleted',
            jsonb_build_object('id', OLD.id, 'slug', OLD.slug, 'deleted', true));
    ELSIF webhook_organization(NEW) - 'updated_at' - 'created_by'
        IS DISTINCT FROM webhook_organization(OLD) - 'updated_at' - 'created_by' THEN
        PERFORM enqueue_webhook(NEW.app_id, 'organization.updated', webhook_organization(NEW));
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER organizations_webhook AFTER INSERT OR UPDATE OR DELETE ON organizations
    FOR EACH ROW EXECUTE FUNCTION webhook_organization_changed();

CREATE FUNCTION organization_member_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    m organization_members := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    event TEXT := CASE TG_OP WHEN 'INSERT' THEN 'organization.member_added'
        WHEN 'UPDATE' THEN 'organization.member_updated' ELSE 'organization.member_removed' END;
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- With the organization itself going, that's the news.
        IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = m.organization_id) THEN
            RETURN NULL;
        END IF;
        UPDATE sessions SET organization_id = NULL
            WHERE user_id = m.user_id AND organization_id = m.organization_id;
        UPDATE users SET last_organization_id = NULL
            WHERE id = m.user_id AND last_organization_id = m.organization_id;
    END IF;
    PERFORM enqueue_webhook(m.app_id, event, jsonb_build_object(
        'organization_id', m.organization_id,
        'user_id', m.user_id,
        'role', m.role,
        'created_at', m.created_at
    ));
    RETURN NULL;
END;
$$;
CREATE TRIGGER organization_members_changed AFTER INSERT OR UPDATE OR DELETE ON organization_members
    FOR EACH ROW EXECUTE FUNCTION organization_member_changed();
