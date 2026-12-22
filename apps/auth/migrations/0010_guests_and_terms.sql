-- People using the app before they make an account.
ALTER TABLE users ADD COLUMN guest BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX users_guests ON users (last_active_at) WHERE guest;
-- When they agreed to the app's terms, if they've been asked.
ALTER TABLE users ADD COLUMN legal_accepted_at TIMESTAMPTZ;

-- A sign-in can also wait for the terms, belong to a guest on their way to an
-- account, or be a link the app's own server made.
ALTER TABLE pending_sign_ins ADD COLUMN stage TEXT NOT NULL DEFAULT 'second';
-- The second step they already passed, when it's the terms they're waiting for.
ALTER TABLE pending_sign_ins ADD COLUMN second TEXT;

-- Solved puzzles, so each lets one request through.
CREATE TABLE spent_proofs (
    proof_hash BYTEA PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE OR REPLACE FUNCTION webhook_user(u users) RETURNS JSONB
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
        'guest', u.guest,
        'legal_accepted_at', u.legal_accepted_at,
        'created_at', u.created_at,
        'updated_at', u.updated_at
    );
$$;
