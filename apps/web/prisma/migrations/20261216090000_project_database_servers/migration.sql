-- Each database records the server it lives on. Databases made before this
-- live on the first server, in Cape Town on Postgres 17.
ALTER TABLE "project_databases" ADD COLUMN "serverId" TEXT NOT NULL DEFAULT 'cpt1-pg17';
ALTER TABLE "project_databases" ALTER COLUMN "serverId" DROP DEFAULT;
