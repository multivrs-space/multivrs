-- A database has a Production and, if wanted, a Development side.
ALTER TABLE "project_databases" ADD COLUMN "environment" TEXT NOT NULL DEFAULT 'production';
ALTER TABLE "project_databases" ADD COLUMN "productionId" TEXT;

-- When it was last used, and where its data is while it's paused or moving.
ALTER TABLE "project_databases" ADD COLUMN "lastActiveAt" TIMESTAMP(3);
ALTER TABLE "project_databases" ADD COLUMN "activityCount" BIGINT;
ALTER TABLE "project_databases" ADD COLUMN "pausedAt" TIMESTAMP(3);
ALTER TABLE "project_databases" ADD COLUMN "archiveKey" TEXT;
ALTER TABLE "project_databases" ADD COLUMN "moveToServerId" TEXT;

CREATE UNIQUE INDEX "project_databases_productionId_key" ON "project_databases"("productionId");
ALTER TABLE "project_databases" ADD CONSTRAINT "project_databases_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "project_databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Both sides share a name.
DROP INDEX "project_databases_projectId_name_key";
CREATE UNIQUE INDEX "project_databases_projectId_name_environment_key" ON "project_databases"("projectId", "name", "environment");
