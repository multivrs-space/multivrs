-- Secrets a project's own server code uses.
CREATE TABLE "project_keys" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "project_keys_keyHash_key" ON "project_keys"("keyHash");
CREATE INDEX "project_keys_projectId_createdAt_idx" ON "project_keys"("projectId", "createdAt");
ALTER TABLE "project_keys" ADD CONSTRAINT "project_keys_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "projects" ADD COLUMN "realtimeBlockedUntil" TIMESTAMP(3);

-- A database's automatic API.
ALTER TABLE "project_databases" ADD COLUMN "apiKey" TEXT;
ALTER TABLE "project_databases" ADD COLUMN "apiSecretHash" TEXT;
ALTER TABLE "project_databases" ADD COLUMN "apiSecretHint" TEXT;
ALTER TABLE "project_databases" ADD COLUMN "apiIssuer" TEXT;
ALTER TABLE "project_databases" ADD COLUMN "apiAudience" TEXT;
CREATE UNIQUE INDEX "project_databases_apiKey_key" ON "project_databases"("apiKey");
CREATE UNIQUE INDEX "project_databases_apiSecretHash_key" ON "project_databases"("apiSecretHash");
