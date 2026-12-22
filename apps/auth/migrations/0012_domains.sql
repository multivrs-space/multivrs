-- An app's own address for its sign-in pages, such as login.example.com. The
-- one it started with keeps working beside it.
ALTER TABLE apps
    ADD COLUMN domain text,
    ADD COLUMN domain_active boolean NOT NULL DEFAULT false;

-- Only one app can use a domain. Until it works, asking for one holds nothing.
CREATE UNIQUE INDEX apps_domain ON apps (domain) WHERE domain_active;

-- Which of its addresses a provider sign-in began on, to go back to that one.
ALTER TABLE oauth_states ADD COLUMN origin text;
