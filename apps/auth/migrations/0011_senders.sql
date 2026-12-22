-- An app's own mail server, for emails that come from its own address.
CREATE TABLE app_senders (
    app_id text PRIMARY KEY REFERENCES apps (id) ON DELETE CASCADE,
    host text NOT NULL,
    port integer NOT NULL,
    username text NOT NULL,
    password_enc bytea NOT NULL,
    from_address text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- The last time it refused one of our emails, and why.
    failed_at timestamptz,
    failure text
);
