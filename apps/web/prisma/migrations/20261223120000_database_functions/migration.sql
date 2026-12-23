-- Since when a database has functions, whose schedules the API service keeps.
ALTER TABLE "project_databases" ADD COLUMN "functionsAt" TIMESTAMP(3);
