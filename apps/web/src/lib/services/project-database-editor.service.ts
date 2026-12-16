import "server-only";
import type {
  DatabaseFilter,
  DatabaseNewColumn,
  DatabaseRowKey,
  DatabaseRowValues,
  DatabaseSort,
} from "@/features/dashboard/types/database.types";
import {
  addTableColumn,
  createTable,
  deleteTableRows,
  dropTable,
  dropTableColumn,
  insertTableRow,
  readTable,
  schemaOutline,
  updateTableRow,
} from "@/lib/databases/table-editor";
import { findDatabase, loginOf } from "@/lib/services/project-database.service";
import {
  databaseQueries,
  deleteDatabaseQuery,
  saveDatabaseQuery,
} from "@/lib/services/project-database-queries.service";

/**
 * The table editor and SQL editor behind access checks: anyone who can open
 * the database reads it; changing it takes edit access.
 */

/** Page sizes the table editor offers. */
export const TABLE_PAGE_SIZES = [25, 50, 100, 500] as const;

async function readLogin(userId: string, databaseId: string) {
  return loginOf(await findDatabase(userId, databaseId, "read"));
}

async function editLogin(userId: string, databaseId: string) {
  return loginOf(await findDatabase(userId, databaseId, "update"));
}

export async function readTableOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  options: {
    page: number;
    size: number;
    filters: DatabaseFilter[];
    sort: DatabaseSort[];
  },
) {
  const size = (TABLE_PAGE_SIZES as readonly number[]).includes(options.size)
    ? options.size
    : 100;
  return readTable(await readLogin(userId, databaseId), schema, table, {
    limit: size,
    offset: Math.max(0, options.page) * size,
    filters: options.filters,
    sort: options.sort,
  });
}

export async function schemaOutlineOf(userId: string, databaseId: string) {
  return schemaOutline(await readLogin(userId, databaseId));
}

export async function insertRowOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  values: DatabaseRowValues,
) {
  return insertTableRow(
    await editLogin(userId, databaseId),
    schema,
    table,
    values,
  );
}

export async function updateRowOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  key: DatabaseRowKey,
  values: DatabaseRowValues,
) {
  return updateTableRow(
    await editLogin(userId, databaseId),
    schema,
    table,
    key,
    values,
  );
}

export async function deleteRowsOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  keys: DatabaseRowKey[],
) {
  return deleteTableRows(
    await editLogin(userId, databaseId),
    schema,
    table,
    keys,
  );
}

export async function createTableOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  columns: DatabaseNewColumn[],
) {
  return createTable(
    await editLogin(userId, databaseId),
    schema,
    table,
    columns,
  );
}

export async function addColumnOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  column: DatabaseNewColumn,
) {
  return addTableColumn(
    await editLogin(userId, databaseId),
    schema,
    table,
    column,
  );
}

export async function dropColumnOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
  column: string,
) {
  return dropTableColumn(
    await editLogin(userId, databaseId),
    schema,
    table,
    column,
  );
}

export async function dropTableOf(
  userId: string,
  databaseId: string,
  schema: string,
  table: string,
) {
  return dropTable(await editLogin(userId, databaseId), schema, table);
}

/** Saved queries belong to the people who can run SQL here. */
export async function queriesOf(userId: string, databaseId: string) {
  const row = await findDatabase(userId, databaseId, "update");
  return databaseQueries(userId, row.id);
}

export async function saveQueryOf(
  userId: string,
  databaseId: string,
  input: { id?: string | null; name: string; sql: string },
) {
  const row = await findDatabase(userId, databaseId, "update");
  return saveDatabaseQuery(userId, row.id, input);
}

export async function deleteQueryOf(
  userId: string,
  databaseId: string,
  queryId: string,
) {
  const row = await findDatabase(userId, databaseId, "update");
  return deleteDatabaseQuery(userId, row.id, queryId);
}
