-- CreateTable
CREATE TABLE "project_databases" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "databaseName" TEXT NOT NULL,
    "roleName" TEXT NOT NULL,
    "encryptedPassword" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "environmentKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ready',
    "sizeBytes" BIGINT,
    "measuredAt" TIMESTAMP(3),
    "readOnlyReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_databases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_database_samples" (
    "id" TEXT NOT NULL,
    "databaseId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "connections" INTEGER NOT NULL,
    "commits" BIGINT NOT NULL,
    "rollbacks" BIGINT NOT NULL,
    "rowsRead" BIGINT NOT NULL,
    "rowsInserted" BIGINT NOT NULL,
    "rowsUpdated" BIGINT NOT NULL,
    "rowsDeleted" BIGINT NOT NULL,
    "blocksHit" BIGINT NOT NULL,
    "blocksRead" BIGINT NOT NULL,
    "deadlocks" BIGINT NOT NULL,

    CONSTRAINT "project_database_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_database_restores" (
    "id" TEXT NOT NULL,
    "sourceDatabaseId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "targetDatabaseId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "taskArn" TEXT,
    "error" TEXT,
    "requestedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "project_database_restores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_databases_databaseName_key" ON "project_databases"("databaseName");

-- CreateIndex
CREATE UNIQUE INDEX "project_databases_roleName_key" ON "project_databases"("roleName");

-- CreateIndex
CREATE INDEX "project_databases_projectId_createdAt_idx" ON "project_databases"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "project_databases_projectId_name_key" ON "project_databases"("projectId", "name");

-- CreateIndex
CREATE INDEX "project_database_samples_at_idx" ON "project_database_samples"("at");

-- CreateIndex
CREATE UNIQUE INDEX "project_database_samples_databaseId_at_key" ON "project_database_samples"("databaseId", "at");

-- CreateIndex
CREATE INDEX "project_database_restores_sourceDatabaseId_createdAt_idx" ON "project_database_restores"("sourceDatabaseId", "createdAt");

-- CreateIndex
CREATE INDEX "project_database_restores_targetDatabaseId_idx" ON "project_database_restores"("targetDatabaseId");

-- AddForeignKey
ALTER TABLE "project_databases" ADD CONSTRAINT "project_databases_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_database_samples" ADD CONSTRAINT "project_database_samples_databaseId_fkey" FOREIGN KEY ("databaseId") REFERENCES "project_databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_database_restores" ADD CONSTRAINT "project_database_restores_targetDatabaseId_fkey" FOREIGN KEY ("targetDatabaseId") REFERENCES "project_databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

