CREATE SCHEMA IF NOT EXISTS _mv;
CREATE TABLE IF NOT EXISTS _mv.collections (
  name text PRIMARY KEY,
  rules jsonb NOT NULL,
  indexes jsonb NOT NULL DEFAULT '[]',
  schema jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE _mv.collections ADD COLUMN IF NOT EXISTS search jsonb;
CREATE TABLE IF NOT EXISTS _mv.documents (
  collection text NOT NULL,
  id text NOT NULL,
  body jsonb NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id)
);
CREATE INDEX IF NOT EXISTS documents_by_age
  ON _mv.documents (collection, created_at, id);
CREATE OR REPLACE FUNCTION _mv.document_changed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$ BEGIN
    NEW.version := OLD.version + 1;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END $$;
CREATE OR REPLACE TRIGGER document_changed BEFORE UPDATE ON _mv.documents
  FOR EACH ROW EXECUTE FUNCTION _mv.document_changed();
ALTER TABLE _mv.documents REPLICA IDENTITY FULL;
ALTER TABLE _mv.collections REPLICA IDENTITY FULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname = 'multivrs_live') THEN
    CREATE PUBLICATION multivrs_live;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication_tables
                  WHERE pubname = 'multivrs_live' AND schemaname = '_mv') THEN
    ALTER PUBLICATION multivrs_live ADD TABLE _mv.documents, _mv.collections;
  END IF;
END $$;
