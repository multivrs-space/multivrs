import { NextResponse } from "next/server";
import { DatabaseError } from "pg";

/**
 * Postgres's own answer to a query (a typo, a missing table, a timeout) is
 * the customer's to read and fix, so it's a 400 with Postgres's words, not a
 * platform failure.
 */
export function postgresFailure(
  error: unknown,
  sql?: string,
): NextResponse | null {
  if (!(error instanceof DatabaseError)) return null;
  const reason =
    error.code === "57014"
      ? "The query ran longer than 15 seconds and was stopped."
      : error.message;
  // Postgres runs statements sent together as one transaction, so a failure
  // late in the run undoes the ones before it; say so, or the earlier
  // statements look like they worked.
  const message =
    sql && isBatch(sql)
      ? `${reason.replace(/\.$/, "")}. Statements run together are undone together, so nothing in this run was saved.`
      : reason;
  return NextResponse.json(
    {
      error: {
        code: "query_failed",
        message,
        sqlState: error.code ?? null,
        position: error.position ? Number(error.position) : null,
        detail: error.detail ?? null,
        hint: error.hint ?? null,
      },
    },
    { status: 400 },
  );
}

/** More than one statement, judged by a semicolon followed by more SQL. */
function isBatch(sql: string): boolean {
  return /;\s*\S/.test(sql.trim().replace(/;+$/, ""));
}
