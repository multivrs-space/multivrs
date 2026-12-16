-- A database belongs to an account; attaching it to a project is optional.
ALTER TABLE "project_databases" ADD COLUMN "ownerId" TEXT;

UPDATE "project_databases" AS d
SET "ownerId" = p."ownerId"
FROM "projects" AS p
WHERE p."id" = d."projectId";

ALTER TABLE "project_databases" ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "project_databases" ALTER COLUMN "projectId" DROP NOT NULL;

CREATE INDEX "project_databases_ownerId_createdAt_idx" ON "project_databases"("ownerId", "createdAt");

ALTER TABLE "project_databases" ADD CONSTRAINT "project_databases_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Saved queries and query history from the SQL editor, per person.
CREATE TABLE "project_database_queries" (
    "id" TEXT NOT NULL,
    "databaseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT,
    "sql" TEXT NOT NULL,
    "succeeded" BOOLEAN,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_database_queries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "project_database_queries_databaseId_userId_updatedAt_idx" ON "project_database_queries"("databaseId", "userId", "updatedAt");

ALTER TABLE "project_database_queries" ADD CONSTRAINT "project_database_queries_databaseId_fkey" FOREIGN KEY ("databaseId") REFERENCES "project_databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "project_database_queries" ADD CONSTRAINT "project_database_queries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
