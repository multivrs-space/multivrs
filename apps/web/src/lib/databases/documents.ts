import "server-only";
import { createHash } from "node:crypto";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@multivrs/error-utils";
import { type Client, DatabaseError, escapeLiteral } from "pg";
import { z } from "zod";
import {
  type DocumentCollection,
  type DocumentPage,
  MOST_COUNTED,
  type StoredDocument,
} from "@/features/dashboard/types/database-documents.types";
import { inTransaction, MAKE_LIVE_PUBLICATION } from "@/lib/databases/data-api";
import {
  createLiveLogin,
  type DatabaseLogin,
  withDatabase,
} from "@/lib/databases/postgres-server";
import {
  type collectionIndexSchema,
  collectionRulesSchema,
  type saveDocumentSchema,
  type updateCollectionSchema,
} from "@/lib/schemas/database-documents.schemas";

/**
 * Collections of JSON documents, in a schema of our own in the customer's
 * database: one table for every document and one for what we know of each
 * collection. The API service (apps/data-api) reads and changes them for
 * apps, and applies the rules; here is what the dashboard needs.
 */

const MOST_COLLECTIONS = 100;
const MOST_INDEXES = 10;
const PAGE = 50;
const INDEX_TIMEOUT_MS = 60_000;

const MAKE = `
CREATE SCHEMA IF NOT EXISTS _mv;
CREATE TABLE IF NOT EXISTS _mv.collections (
  name text PRIMARY KEY,
  rules jsonb NOT NULL,
  indexes jsonb NOT NULL DEFAULT '[]',
  schema jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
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
${MAKE_LIVE_PUBLICATION}
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication_tables
                  WHERE pubname = 'multivrs_live' AND schemaname = '_mv') THEN
    ALTER PUBLICATION multivrs_live ADD TABLE _mv.documents, _mv.collections;
  END IF;
END $$;`;

const NOBODY = { who: "nobody" } as const;
const CLOSED = {
  select: NOBODY,
  insert: NOBODY,
  update: NOBODY,
  delete: NOBODY,
};

type CollectionRow = Omit<DocumentCollection, "rules"> & { rules: unknown };

async function isSetUp(client: Client): Promise<boolean> {
  const { rows } = await client.query<{ there: boolean }>(
    "SELECT to_regclass('_mv.collections') IS NOT NULL AS there",
  );
  return rows[0]?.there ?? false;
}

async function readCollections(client: Client): Promise<DocumentCollection[]> {
  if (!(await isSetUp(client))) return [];
  const { rows } = await client.query<CollectionRow>(
    `SELECT c.name, c.rules, c.indexes, c.schema,
            (SELECT count(*)::int FROM (
               SELECT FROM _mv.documents d WHERE d.collection = c.name
                LIMIT ${MOST_COUNTED + 1}) counted) AS documents
       FROM _mv.collections c ORDER BY c.name`,
  );
  return rows.map((row) => ({
    ...row,
    rules: collectionRulesSchema.catch(CLOSED).parse(row.rules),
  }));
}

async function findCollection(client: Client, name: string) {
  const found = (await readCollections(client)).find(
    (one) => one.name === name,
  );
  if (!found) throw new NotFoundError(`There's no collection called ${name}`);
  return found;
}

export function listCollections(
  login: DatabaseLogin,
): Promise<DocumentCollection[]> {
  return withDatabase(login, readCollections);
}

/** A new, empty collection, closed until someone gives it rules. */
export async function createCollection(login: DatabaseLogin, name: string) {
  const made = await withDatabase(login, async (client) => {
    const existing = await readCollections(client);
    if (existing.some((one) => one.name === name)) {
      throw new ConflictError(`There's already a collection called ${name}`);
    }
    if (existing.length >= MOST_COLLECTIONS) {
      throw new ValidationError(
        `A database has at most ${MOST_COLLECTIONS} collections`,
      );
    }
    await inTransaction(
      client,
      `${MAKE}
       INSERT INTO _mv.collections (name, rules)
         VALUES (${escapeLiteral(name)}, ${escapeLiteral(JSON.stringify(CLOSED))})
         ON CONFLICT DO NOTHING;`,
    );
    return existing.length === 0;
  });
  if (made) await createLiveLogin(login);
}

export async function updateCollection(
  login: DatabaseLogin,
  name: string,
  changes: z.infer<typeof updateCollectionSchema>,
) {
  const sets: string[] = [];
  if (changes.rules) {
    sets.push(`rules = ${escapeLiteral(JSON.stringify(changes.rules))}`);
  }
  if (changes.schema !== undefined) {
    sets.push(
      `schema = ${changes.schema ? escapeLiteral(JSON.stringify(changes.schema)) : "NULL"}`,
    );
  }
  if (!sets.length) return;
  await withDatabase(login, async (client) => {
    await findCollection(client, name);
    await inTransaction(
      client,
      `UPDATE _mv.collections SET ${sets.join(", ")} WHERE name = ${escapeLiteral(name)};`,
    );
  });
}

const indexName = (collection: string, fields: string[]) =>
  `documents_${createHash("sha256")
    .update(JSON.stringify([collection, fields]))
    .digest("hex")
    .slice(0, 20)}`;

/**
 * The field as the API service's queries have it (documents.rs), letter for
 * letter: Postgres only uses an index for the very expression it was made on.
 */
function fieldSql(field: string): string {
  if (field === "_createdAt") return "created_at";
  if (field === "_updatedAt") return "updated_at";
  return `(COALESCE(body #> '{${field.split(".").join(",")}}'::text[], 'null'::jsonb))`;
}

/** Statements that can't be in a transaction, with time to finish. */
async function alone(client: Client, sql: string) {
  await client.query("SET default_transaction_read_only = off");
  await client.query(`SET statement_timeout = ${INDEX_TIMEOUT_MS}`);
  await client.query(sql);
}

/** Make finding or sorting by these fields fast, however many there are. */
export async function addCollectionIndex(
  login: DatabaseLogin,
  name: string,
  { fields }: z.infer<typeof collectionIndexSchema>,
) {
  await withDatabase(login, async (client) => {
    const { indexes } = await findCollection(client, name);
    if (indexes.some((one) => one.join() === fields.join())) {
      throw new ConflictError("That index is already there");
    }
    if (indexes.length >= MOST_INDEXES) {
      throw new ValidationError(
        `A collection has at most ${MOST_INDEXES} indexes`,
      );
    }
    const index = indexName(name, fields);
    const drop = `DROP INDEX CONCURRENTLY IF EXISTS _mv.${index}`;
    try {
      // What a failed try left behind.
      await alone(client, drop);
      // Without holding up anyone who is writing meanwhile.
      await alone(
        client,
        `CREATE INDEX CONCURRENTLY ${index} ON _mv.documents
           (${[...fields.map(fieldSql), "id"].join(", ")})
           WHERE collection = ${escapeLiteral(name)}`,
      );
    } catch (error) {
      await alone(client, drop).catch(() => undefined);
      if (!(error instanceof DatabaseError)) throw error;
      throw new ValidationError(
        error.code === "57014"
          ? "Making the index took too long. Try again when it's quieter."
          : error.code === "54000"
            ? "Some documents have a value there that's too long to index."
            : error.message,
      );
    }
    await inTransaction(
      client,
      `UPDATE _mv.collections
          SET indexes = indexes || ${escapeLiteral(JSON.stringify([fields]))}::jsonb
        WHERE name = ${escapeLiteral(name)};`,
    );
  });
}

export async function removeCollectionIndex(
  login: DatabaseLogin,
  name: string,
  { fields }: z.infer<typeof collectionIndexSchema>,
) {
  await withDatabase(login, async (client) => {
    const { indexes } = await findCollection(client, name);
    const left = indexes.filter((one) => one.join() !== fields.join());
    await inTransaction(
      client,
      `UPDATE _mv.collections SET indexes = ${escapeLiteral(JSON.stringify(left))}
        WHERE name = ${escapeLiteral(name)};`,
    );
    await alone(
      client,
      `DROP INDEX CONCURRENTLY IF EXISTS _mv.${indexName(name, fields)}`,
    );
  });
}

/** Delete a collection with everything in it. */
export async function deleteCollection(login: DatabaseLogin, name: string) {
  await withDatabase(login, async (client) => {
    const { indexes } = await findCollection(client, name);
    const collection = escapeLiteral(name);
    await inTransaction(
      client,
      `${indexes.map((fields) => `DROP INDEX IF EXISTS _mv.${indexName(name, fields)};`).join("\n")}
       DELETE FROM _mv.collections WHERE name = ${collection};
       DELETE FROM _mv.documents WHERE collection = ${collection};`,
    );
  });
}

/** What the collection's schema has against a document, checked as for apps. */
function assertFits(
  { name, schema }: DocumentCollection,
  body: Record<string, unknown>,
) {
  if (!schema) return;
  let shape: z.ZodType;
  try {
    shape = z.fromJSONSchema(schema);
  } catch {
    // Uses something only the API service knows; it checks apps' changes.
    return;
  }
  const { error } = shape.safeParse(body);
  const issue = error?.issues[0];
  if (!issue) return;
  const at = issue.path.join(".");
  throw new ValidationError(
    `Doesn't fit ${name}'s schema: ${at ? `${at}: ` : ""}${issue.message}`,
  );
}

const DOCUMENT = `id, version::int AS version, body,
  to_json(created_at) #>> '{}' AS "createdAt",
  to_json(updated_at) #>> '{}' AS "updatedAt"`;

/** Newest first. `after` is the `next` of the page before. */
export async function listDocuments(
  login: DatabaseLogin,
  name: string,
  { after, id }: { after?: string; id?: string },
): Promise<DocumentPage> {
  const [at, last] = after ? splitCursor(after) : [null, null];
  const { rows } = await withDatabase(login, async (client) => {
    await findCollection(client, name);
    return client.query<StoredDocument>(
      `SELECT ${DOCUMENT} FROM _mv.documents
        WHERE collection = $1 AND ($2::text IS NULL OR id = $2)
          AND ($3::timestamptz IS NULL OR (created_at, id) < ($3, $4))
        ORDER BY created_at DESC, id DESC LIMIT ${PAGE + 1}`,
      [name, id || null, at, last],
    );
  });
  const documents = rows.slice(0, PAGE);
  const end = documents.at(-1);
  return {
    documents,
    next: rows.length > PAGE && end ? `${end.createdAt} ${end.id}` : null,
  };
}

function splitCursor(cursor: string): [string, string] {
  const space = cursor.indexOf(" ");
  const at = cursor.slice(0, space);
  if (space < 0 || Number.isNaN(Date.parse(at))) {
    throw new ValidationError("That page isn't there");
  }
  return [at, cursor.slice(space + 1)];
}

/** Add a document, or save one that's still at the version that was edited. */
export async function saveDocument(
  login: DatabaseLogin,
  name: string,
  { body, id, version }: z.infer<typeof saveDocumentSchema>,
): Promise<StoredDocument> {
  return withDatabase(login, async (client) => {
    assertFits(await findCollection(client, name), body);
    if (version === undefined) {
      const { rows } = await client.query<StoredDocument>(
        `INSERT INTO _mv.documents (collection, id, body)
           VALUES ($1, coalesce($2, replace(gen_random_uuid()::text, '-', '')), $3)
           ON CONFLICT DO NOTHING RETURNING ${DOCUMENT}`,
        [name, id ?? null, JSON.stringify(body)],
      );
      if (rows[0]) return rows[0];
      throw new ConflictError(`There's already a document called ${id}`);
    }
    const { rows } = await client.query<StoredDocument>(
      `UPDATE _mv.documents SET body = $3
        WHERE collection = $1 AND id = $2 AND version = $4 RETURNING ${DOCUMENT}`,
      [name, id, JSON.stringify(body), version],
    );
    if (rows[0]) return rows[0];
    throw new ConflictError(
      "This document changed while you had it open. Open it again to see how.",
    );
  });
}

export async function deleteDocument(
  login: DatabaseLogin,
  name: string,
  id: string,
) {
  await withDatabase(login, (client) =>
    client.query(
      "DELETE FROM _mv.documents WHERE collection = $1 AND id = $2",
      [name, id],
    ),
  );
}
