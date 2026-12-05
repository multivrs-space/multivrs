-- AlterTable
ALTER TABLE "projects" ADD COLUMN "rootDirectory" TEXT,
ADD COLUMN "installCommand" TEXT,
ADD COLUMN "buildCommand" TEXT,
ADD COLUMN "outputDirectory" TEXT;
