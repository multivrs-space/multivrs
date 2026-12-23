import "server-only";
import { ConflictError } from "@multivrs/error-utils";
import type { DatabaseCollections } from "@/features/dashboard/types/database-documents.types";
import { listCollections } from "@/lib/databases/documents";
import type { DatabaseLogin } from "@/lib/databases/postgres-server";
import {
  canEditDatabase,
  findDatabase,
  loginOf,
} from "@/lib/services/project-database.service";

/** The way into a running database's documents, for someone who may. */
export async function documentsLogin(
  userId: string,
  databaseId: string,
  access: "read" | "update",
): Promise<DatabaseLogin> {
  const row = await findDatabase(userId, databaseId, access);
  if (row.status !== "ready") {
    throw new ConflictError("The database has to be running for this");
  }
  return loginOf(row);
}

export async function getDatabaseCollections(
  userId: string,
  databaseId: string,
): Promise<DatabaseCollections> {
  const row = await findDatabase(userId, databaseId, "read");
  const [login, canEdit] = await Promise.all([
    documentsLogin(userId, databaseId, "read"),
    canEditDatabase(userId, row),
  ]);
  return {
    apiOn: row.apiKey !== null,
    canEdit,
    collections: await listCollections(login),
    trustsSignIns: row.apiIssuer !== null,
  };
}
