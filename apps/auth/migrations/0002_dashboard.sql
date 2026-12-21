-- The Multivrs project an app is linked to, if any. The id comes from the
-- dashboard, which checks access to it.
ALTER TABLE apps ADD COLUMN project_id TEXT;
CREATE INDEX apps_owner ON apps (owner_account, created_at DESC);

-- "Who was active lately" for an app's overview.
CREATE INDEX users_app_active ON users (app_id, last_active_at DESC);
