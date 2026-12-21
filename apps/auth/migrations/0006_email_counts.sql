-- Emails each app sent each day (UTC), for the plan's monthly emails.
CREATE TABLE email_counts (
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    day    DATE NOT NULL,
    sent   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (app_id, day)
);
