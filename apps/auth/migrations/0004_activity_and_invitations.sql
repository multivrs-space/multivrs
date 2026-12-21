-- Which days (UTC) each person was active, one row a day, for "who came
-- back" and retention. last_active_at only remembers the latest.
CREATE TABLE user_days (
    app_id  TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     DATE NOT NULL,
    PRIMARY KEY (user_id, day)
);
CREATE INDEX user_days_app ON user_days (app_id, day);

ALTER TABLE users ADD COLUMN last_sign_in_at TIMESTAMPTZ;
CREATE INDEX users_app_signed_in ON users (app_id, last_sign_in_at DESC NULLS LAST, id);

-- What can be known about the time before this table.
INSERT INTO user_days (app_id, user_id, day)
SELECT DISTINCT u.app_id, u.id, (seen.at AT TIME ZONE 'utc')::date
FROM users u
JOIN (
    SELECT user_id, at FROM audit_log WHERE action IN ('session.created', 'token.issued')
    UNION ALL SELECT user_id, created_at FROM sessions
    UNION ALL SELECT user_id, last_active_at FROM sessions
) seen ON seen.user_id = u.id
ON CONFLICT DO NOTHING;

UPDATE users u SET last_sign_in_at = s.at
FROM (
    SELECT user_id, max(at) AS at FROM (
        SELECT user_id, at FROM audit_log WHERE action = 'session.created'
        UNION ALL SELECT user_id, created_at FROM sessions
    ) every_one GROUP BY user_id
) s
WHERE s.user_id = u.id;

-- People let in by name: asked for (the waitlist), invited, or both. The
-- address is the proof; the link's token only fills it in for them.
CREATE TABLE invitations (
    id           TEXT PRIMARY KEY,
    app_id       TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    email        TEXT NOT NULL,
    requested_at TIMESTAMPTZ,
    invited_at   TIMESTAMPTZ,
    joined_at    TIMESTAMPTZ,
    token_hash   BYTEA UNIQUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (app_id, email),
    CHECK (requested_at IS NOT NULL OR invited_at IS NOT NULL)
);
CREATE INDEX invitations_app ON invitations (app_id, created_at DESC);
