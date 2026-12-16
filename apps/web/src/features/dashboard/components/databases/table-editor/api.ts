"use client";

import type {
  DatabaseCell,
  DatabaseFilter,
  DatabaseNewColumn,
  DatabaseRowKey,
  DatabaseRowValues,
  DatabaseSort,
  DatabaseTableColumn,
  DatabaseTableRows,
} from "@/features/dashboard/types/database.types";
import { readJson } from "../use-database-resource";

/** Calls the table editor's API for one database. */
export function tableApi(databaseId: string) {
  const base = `/api/databases/${databaseId}/tables`;
  const tableUrl = (schema: string, table: string) =>
    `${base}/${encodeURIComponent(schema)}/${encodeURIComponent(table)}`;
  const send = <T>(
    url: string,
    method: string,
    body: unknown,
    fallback: string,
  ) =>
    fetch(url, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method,
    }).then((response) => readJson<T>(response, fallback));

  return {
    read(
      schema: string,
      table: string,
      options: {
        page: number;
        size: number;
        filters: DatabaseFilter[];
        sort: DatabaseSort[];
      },
    ) {
      const query = new URLSearchParams({
        page: String(options.page),
        size: String(options.size),
        filters: JSON.stringify(options.filters),
        sort: JSON.stringify(options.sort),
      });
      return fetch(`${tableUrl(schema, table)}?${query}`).then((response) =>
        readJson<DatabaseTableRows>(response, "The rows didn't load"),
      );
    },
    insert(schema: string, table: string, values: DatabaseRowValues) {
      return send<{ row: DatabaseCell[] }>(
        `${tableUrl(schema, table)}/rows`,
        "POST",
        { values },
        "The row wasn't added",
      );
    },
    update(
      schema: string,
      table: string,
      key: DatabaseRowKey,
      values: DatabaseRowValues,
    ) {
      return send<{ row: DatabaseCell[] }>(
        `${tableUrl(schema, table)}/rows`,
        "PATCH",
        { key, values },
        "The change wasn't saved",
      );
    },
    remove(schema: string, table: string, keys: DatabaseRowKey[]) {
      return send<{ deleted: number }>(
        `${tableUrl(schema, table)}/rows`,
        "DELETE",
        { keys },
        "The rows weren't deleted",
      );
    },
    createTable(schema: string, name: string, columns: DatabaseNewColumn[]) {
      return send<{ schema: string; name: string }>(
        base,
        "POST",
        { schema, name, columns },
        "The table wasn't created",
      );
    },
    dropTable(schema: string, table: string) {
      return fetch(tableUrl(schema, table), { method: "DELETE" }).then(
        (response) => readJson<unknown>(response, "The table wasn't dropped"),
      );
    },
    addColumn(schema: string, table: string, column: DatabaseNewColumn) {
      return send<unknown>(
        `${tableUrl(schema, table)}/columns`,
        "POST",
        column,
        "The column wasn't added",
      );
    },
    dropColumn(schema: string, table: string, column: string) {
      return fetch(
        `${tableUrl(schema, table)}/columns?name=${encodeURIComponent(column)}`,
        { method: "DELETE" },
      ).then((response) =>
        readJson<unknown>(response, "The column wasn't dropped"),
      );
    },
  };
}

/** A row's primary key, read from its cells. */
export function keyOf(
  columns: DatabaseTableColumn[],
  row: DatabaseCell[],
): DatabaseRowKey {
  const key: DatabaseRowKey = {};
  columns.forEach((column, index) => {
    if (column.primary) key[column.name] = row[index] ?? null;
  });
  return key;
}

/** How a cell reads as text in an input; null stays null. */
export function textOf(value: DatabaseCell): string | null {
  return value === null ? null : String(value);
}

/** Pretty JSON for editing, or the text as it was if it isn't JSON. */
export function prettyJson(value: string | null): string {
  if (value === null) return "";
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

export function isJson(type: string) {
  return type === "json" || type === "jsonb";
}

export function isBool(type: string) {
  return type === "boolean";
}
