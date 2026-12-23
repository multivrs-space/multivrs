import "server-only";
import {
  ConfigurationError,
  ConflictError,
  type ErrorCode,
  MultivrsError,
} from "@multivrs/error-utils";
import type {
  DatabaseFunctions,
  FunctionDeployment,
  FunctionVariable,
} from "@/features/dashboard/types/database-functions.types";
import {
  canEditDatabase,
  findDatabase,
} from "@/lib/services/project-database.service";
import { databaseApiUrl } from "./project-database-api.service";

/** What the service says a function threw belongs to whoever wrote it. */
const CODE_OF: Record<number, ErrorCode> = {
  403: "forbidden",
  404: "not_found",
  409: "conflict",
};

/** Ask the API service about one database's functions, as its owner. */
async function ask<T>(
  publicKey: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const url = databaseApiUrl();
  const token = process.env.MULTIVRS_SERVE_TOKEN;
  if (!url || !token) {
    throw new ConfigurationError("Functions aren't available here yet");
  }
  const response = await fetch(`${url}/functions${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      "x-api-key": publicKey,
      "x-control-token": token,
    },
    method,
    redirect: "error",
    // An action may take ten minutes, but nobody waits here that long.
    signal: AbortSignal.timeout(60_000),
  }).catch((cause: unknown) => {
    throw new MultivrsError(
      "configuration_error",
      cause instanceof Error && cause.name === "TimeoutError"
        ? "It's still going after a minute. Its log line shows up when it's done."
        : "The functions service didn't answer. Try again in a moment.",
      503,
    );
  });
  const answer = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string };
  } | null;
  if (response.ok && answer) return answer.data as T;
  // An old service, or one that is restarting, has no message of its own.
  const status = response.status === 401 ? 503 : response.status;
  throw new MultivrsError(
    CODE_OF[status] ?? (status < 500 ? "validation_error" : "internal_error"),
    answer?.error?.message ?? "The functions service didn't answer. Try again.",
    status,
  );
}

export async function getDatabaseFunctions(
  userId: string,
  databaseId: string,
): Promise<DatabaseFunctions> {
  const row = await findDatabase(userId, databaseId, "read");
  const url = databaseApiUrl();
  const [canEdit, deployed] = await Promise.all([
    canEditDatabase(userId, row),
    row.apiKey && url
      ? ask<FunctionDeployment | null>(row.apiKey, "GET", "")
      : null,
  ]);
  return {
    apiOn: row.apiKey !== null,
    canEdit,
    deployed,
    httpUrl: row.apiKey && url ? `${url}/http/${row.apiKey}` : null,
    url,
  };
}

/** Anything else about them. Changing or running needs edit access. */
export async function askDatabaseFunctions(
  userId: string,
  databaseId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const access = method === "GET" ? "read" : "update";
  const row = await findDatabase(userId, databaseId, access);
  if (row.status !== "ready") {
    throw new ConflictError("The database has to be running for this");
  }
  if (!row.apiKey) throw new ConflictError("Turn the database's API on first");
  return ask(row.apiKey, method, path, body);
}

/** Their values are often keys, so only people who may change them see them. */
export async function getFunctionVariables(
  userId: string,
  databaseId: string,
): Promise<FunctionVariable[]> {
  const row = await findDatabase(userId, databaseId, "read");
  const [canEdit, variables] = await Promise.all([
    canEditDatabase(userId, row),
    askDatabaseFunctions(userId, databaseId, "GET", "/variables"),
  ]);
  return (variables as FunctionVariable[]).map((one) =>
    canEdit ? one : { ...one, value: null },
  );
}
