CREATE TABLE IF NOT EXISTS _mv.deployments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL,
  manifest jsonb NOT NULL,
  made_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS _mv.active (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  deployment bigint REFERENCES _mv.deployments,
  revision bigint NOT NULL DEFAULT 0
);
INSERT INTO _mv.active DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS _mv.variables (
  name text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS _mv.jobs (
  id text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', ''),
  function text NOT NULL,
  args jsonb NOT NULL,
  state text NOT NULL DEFAULT 'waiting',
  run_at timestamptz NOT NULL,
  cron text,
  tries int NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_waiting ON _mv.jobs (run_at) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS jobs_running ON _mv.jobs (started_at) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS jobs_finished ON _mv.jobs (finished_at) WHERE finished_at IS NOT NULL;
CREATE OR REPLACE FUNCTION _mv.on_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
  DECLARE
    now_row jsonb;
    old_row jsonb;
  BEGIN
    IF TG_OP <> 'DELETE' THEN now_row := pg_catalog.to_jsonb(NEW); END IF;
    IF TG_OP <> 'INSERT' THEN old_row := pg_catalog.to_jsonb(OLD); END IF;
    IF TG_TABLE_SCHEMA = '_mv' THEN
      -- A document as people know it, not as we keep it.
      now_row := (now_row -> 'body') || pg_catalog.jsonb_build_object(
        '_id', now_row -> 'id', '_version', now_row -> 'version',
        '_createdAt', now_row -> 'created_at', '_updatedAt', now_row -> 'updated_at');
      old_row := (old_row -> 'body') || pg_catalog.jsonb_build_object(
        '_id', old_row -> 'id', '_version', old_row -> 'version',
        '_createdAt', old_row -> 'created_at', '_updatedAt', old_row -> 'updated_at');
    END IF;
    INSERT INTO _mv.jobs (function, args, run_at)
      VALUES (TG_ARGV[0], pg_catalog.jsonb_build_object(
        'type', pg_catalog.lower(TG_OP), 'now', now_row, 'before', old_row),
        pg_catalog.clock_timestamp());
    -- Once for the whole transaction, however many rows it changes.
    IF coalesce(pg_catalog.current_setting('multivrs.told', true), '') = '' THEN
      PERFORM pg_catalog.pg_notify('multivrs_jobs', ''),
        pg_catalog.set_config('multivrs.told', 'yes', true);
    END IF;
    RETURN NULL;
  END $$;
REVOKE ALL ON FUNCTION _mv.on_change() FROM PUBLIC;
CREATE TABLE IF NOT EXISTS _mv.crons (
  name text PRIMARY KEY,
  every jsonb NOT NULL,
  function text NOT NULL,
  args jsonb NOT NULL,
  next_at timestamptz NOT NULL,
  last_at timestamptz
);
CREATE TABLE IF NOT EXISTS _mv.function_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL,
  function text NOT NULL,
  kind text NOT NULL,
  source text NOT NULL,
  ms int NOT NULL,
  error text,
  lines jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS function_logs_by_time ON _mv.function_logs (at);
ALTER TABLE _mv.active REPLICA IDENTITY FULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication_tables
                  WHERE pubname = 'multivrs_live' AND schemaname = '_mv' AND tablename = 'active') THEN
    ALTER PUBLICATION multivrs_live ADD TABLE _mv.active;
  END IF;
END $$;
