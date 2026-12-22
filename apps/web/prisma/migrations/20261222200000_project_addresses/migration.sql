-- A project's address under the deployment domain, unique across accounts.
-- The slug is only unique inside one account.
ALTER TABLE "projects" ADD COLUMN "address" TEXT;

-- The live project keeps the plain name, then the oldest one. An address is
-- one DNS label, so 63 characters at most.
WITH ranked AS (
  SELECT
    "id",
    rtrim(left("slug", 63), '-') AS "name",
    row_number() OVER (
      PARTITION BY rtrim(left("slug", 63), '-')
      ORDER BY ("productionDeploymentId" IS NOT NULL) DESC, "createdAt", "id"
    ) AS "place"
  FROM "projects"
)
UPDATE "projects" AS p
SET "address" = CASE
  WHEN r."place" = 1 THEN r."name"
  ELSE rtrim(left(r."name", 56), '-') || '-' || substr(md5(p."id"), 1, 6)
END
FROM ranked AS r
WHERE r."id" = p."id";

ALTER TABLE "projects" ALTER COLUMN "address" SET DEFAULT (gen_random_uuid())::text;
ALTER TABLE "projects" ALTER COLUMN "address" SET NOT NULL;
CREATE UNIQUE INDEX "projects_address_key" ON "projects"("address");

-- Addresses of deleted projects. Only the account that had one can use it again.
CREATE TABLE "retired_project_addresses" (
    "address" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retired_project_addresses_pkey" PRIMARY KEY ("address")
);

ALTER TABLE "retired_project_addresses" ENABLE ROW LEVEL SECURITY;

-- A trigger, so projects deleted along with their account are covered too.
CREATE FUNCTION "retire_project_address"() RETURNS trigger AS $$
BEGIN
  INSERT INTO "retired_project_addresses" ("address", "ownerId")
  VALUES (OLD."address", OLD."ownerId")
  ON CONFLICT ("address")
  DO UPDATE SET "ownerId" = EXCLUDED."ownerId", "retiredAt" = CURRENT_TIMESTAMP;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "projects_retire_address"
AFTER DELETE ON "projects"
FOR EACH ROW EXECUTE FUNCTION "retire_project_address"();
