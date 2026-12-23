-- Email domains an organization has shown are its own. People with a proved
-- address there join by themselves, or are offered to.
CREATE TABLE organization_domains (
    id              TEXT PRIMARY KEY,
    app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    domain          TEXT NOT NULL,
    mode            TEXT NOT NULL CHECK (mode IN ('join', 'suggest')),
    role            TEXT NOT NULL,
    token           TEXT NOT NULL,
    verified_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (organization_id, domain)
);
-- Anyone can ask for a domain; only one organization can have it.
CREATE UNIQUE INDEX organization_domains_one ON organization_domains (app_id, domain)
    WHERE verified_at IS NOT NULL;

-- Who has had their turn, so someone taken out doesn't come straight back.
CREATE TABLE organization_domain_joins (
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX organization_domain_joins_user ON organization_domain_joins (user_id);

CREATE FUNCTION organization_member_gone() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO organization_domain_joins (organization_id, user_id)
    SELECT o.id, u.id FROM organizations o, users u
    WHERE o.id = OLD.organization_id AND u.id = OLD.user_id
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END;
$$;
CREATE TRIGGER organization_members_gone AFTER DELETE ON organization_members
    FOR EACH ROW EXECUTE FUNCTION organization_member_gone();

-- Groups inside an organization.
CREATE TABLE organization_teams (
    id              TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    -- Never changes: apps check for it in tokens.
    slug            TEXT NOT NULL,
    name            TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (organization_id, slug),
    UNIQUE (organization_id, id)
);
CREATE TABLE organization_team_members (
    organization_id TEXT NOT NULL,
    team_id         TEXT NOT NULL,
    user_id         TEXT NOT NULL,
    PRIMARY KEY (team_id, user_id),
    -- Only of its own organization's people, and gone when they leave it.
    FOREIGN KEY (organization_id, team_id) REFERENCES organization_teams (organization_id, id) ON DELETE CASCADE,
    FOREIGN KEY (organization_id, user_id) REFERENCES organization_members (organization_id, user_id) ON DELETE CASCADE
);
CREATE INDEX organization_team_members_user ON organization_team_members (organization_id, user_id);
