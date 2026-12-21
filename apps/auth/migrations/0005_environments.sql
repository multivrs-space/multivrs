-- An app has up to two environments, each its own row here, so users, keys
-- and settings stay apart with the filters every query already has. The
-- development one points at its production one and goes when that goes.
ALTER TABLE apps
    ADD COLUMN environment TEXT NOT NULL DEFAULT 'production'
        CHECK (environment IN ('production', 'development')),
    ADD COLUMN production_id TEXT UNIQUE REFERENCES apps(id) ON DELETE CASCADE,
    ADD CONSTRAINT apps_development_has_production
        CHECK ((environment = 'development') = (production_id IS NOT NULL));
