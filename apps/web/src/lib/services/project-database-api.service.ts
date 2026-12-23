import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  ConfigurationError,
  ConflictError,
  NotFoundError,
} from "@multivrs/error-utils";
import type { ProjectDatabase } from "@prisma/client";
import type { z } from "zod";
import type {
  DatabaseApi,
  DatabaseApiSecret,
} from "@/features/dashboard/types/database-api.types";
import {
  listApiTables,
  prepareDataApi,
  setApiRules,
} from "@/lib/databases/data-api";
import {
  apiRoleOf,
  createLiveLogin,
  liveLoginOf,
} from "@/lib/databases/postgres-server";
import { prisma } from "@/lib/prisma";
import type {
  apiSignInSchema,
  tableRulesSchema,
} from "@/lib/schemas/database-api.schemas";
import { getAuthApp } from "@/lib/services/auth-app.service";
import {
  canEditDatabase,
  findDatabase,
  loginOf,
} from "@/lib/services/project-database.service";

const PUBLIC_KEY = "pk_data_";
const SECRET_KEY = "sk_data_";

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** Where the API answers, or null where none is set up. */
export function databaseApiUrl(): string | null {
  return process.env.MULTIVRS_DATA_API_URL?.trim().replace(/\/+$/, "") || null;
}

function newSecret() {
  const secretKey = `${SECRET_KEY}${randomBytes(32).toString("base64url")}`;
  return {
    secretKey,
    data: {
      apiSecretHash: hashOf(secretKey),
      apiSecretHint: `${SECRET_KEY}…${secretKey.slice(-4)}`,
    },
  };
}

/** The database, if the viewer may change it and it's running. */
async function editable(userId: string, databaseId: string) {
  const row = await findDatabase(userId, databaseId, "update");
  if (row.status !== "ready") {
    throw new ConflictError("The database has to be running for this");
  }
  return row;
}

export async function getDatabaseApi(
  userId: string,
  databaseId: string,
): Promise<DatabaseApi> {
  const row = await findDatabase(userId, databaseId, "read");
  const canEdit = await canEditDatabase(userId, row);
  const enabled = row.apiKey !== null;
  return {
    url: databaseApiUrl(),
    enabled,
    publicKey: row.apiKey,
    secretKeyHint: row.apiSecretHint,
    signIn:
      row.apiIssuer && row.apiAudience
        ? { issuer: row.apiIssuer, audience: row.apiAudience }
        : null,
    tables:
      enabled && row.status === "ready"
        ? await listApiTables(loginOf(row))
        : [],
    canEdit,
  };
}

/** Turn the API on. No table is open until someone gives it rules. */
export async function enableDatabaseApi(
  userId: string,
  databaseId: string,
): Promise<DatabaseApiSecret> {
  if (!databaseApiUrl()) {
    throw new ConfigurationError("The database API isn't available here yet");
  }
  const row = await editable(userId, databaseId);
  await prepareDataApi(loginOf(row));
  const { data, secretKey } = newSecret();
  const apiKey = `${PUBLIC_KEY}${randomBytes(18).toString("base64url")}`;
  const { count } = await prisma.projectDatabase.updateMany({
    where: { id: row.id, apiKey: null },
    data: { ...data, apiKey },
  });
  if (!count) throw new ConflictError("The API is already on");
  return { secretKey };
}

/** Turn it off. Both keys stop working; the rules stay for next time. */
export async function disableDatabaseApi(userId: string, databaseId: string) {
  const row = await findDatabase(userId, databaseId, "update");
  await prisma.projectDatabase.update({
    where: { id: row.id },
    data: { apiKey: null, apiSecretHash: null, apiSecretHint: null },
  });
}

/** Replace the secret key. The old one stops working. */
export async function replaceDatabaseApiSecret(
  userId: string,
  databaseId: string,
): Promise<DatabaseApiSecret> {
  const row = await editable(userId, databaseId);
  if (!row.apiKey) throw new ConflictError("Turn the API on first");
  const { data, secretKey } = newSecret();
  await prisma.projectDatabase.update({ where: { id: row.id }, data });
  return { secretKey };
}

/** Choose whose sign-ins count, so rules can tell people apart. */
export async function setDatabaseApiSignIn(
  userId: string,
  databaseId: string,
  input: z.infer<typeof apiSignInSchema>,
) {
  const row = await findDatabase(userId, databaseId, "update");
  let signIn: { issuer: string; audience: string } | null = null;
  if ("authAppId" in input) {
    const app = await getAuthApp(userId, input.authAppId);
    signIn = { issuer: app.issuer, audience: app.id };
  } else if ("issuer" in input) {
    signIn = input;
  }
  await prisma.projectDatabase.update({
    where: { id: row.id },
    data: {
      apiIssuer: signIn?.issuer ?? null,
      apiAudience: signIn?.audience ?? null,
    },
  });
}

export async function setDatabaseApiRules(
  userId: string,
  databaseId: string,
  input: z.infer<typeof tableRulesSchema>,
) {
  const row = await editable(userId, databaseId);
  await setApiRules(loginOf(row), input);
}

/** How the API service reaches a database, by one of its keys. Or null. */
export async function databaseByApiKey(key: string) {
  const secret = key.startsWith(SECRET_KEY);
  const row: ProjectDatabase | null = await prisma.projectDatabase.findUnique({
    where: secret ? { apiSecretHash: hashOf(key) } : { apiKey: key },
  });
  if (!row) return null;
  return { access: secret ? "secret" : "public", login: apiLoginOf(row) };
}

function apiLoginOf(row: ProjectDatabase) {
  const login = loginOf(row);
  return {
    id: row.id,
    host: login.server.adminHost,
    port: login.server.port,
    database: login.databaseName,
    user: login.roleName,
    password: login.password,
    ssl: login.server.ssl,
    apiRole: apiRoleOf(login),
    issuer: row.apiIssuer,
    audience: row.apiAudience,
    live: liveLoginOf(login),
  };
}

/** The databases whose functions may have something to do by themselves. */
export async function databasesWithFunctions() {
  const rows = await prisma.projectDatabase.findMany({
    where: {
      apiKey: { not: null },
      functionsAt: { not: null },
      status: "ready",
    },
  });
  return rows.map(apiLoginOf);
}

/** Functions were deployed to it, and pages may watch what they return. */
export async function databaseHasFunctions(databaseId: string) {
  const row = await prisma.projectDatabase.findUnique({
    where: { id: databaseId },
  });
  if (!row) throw new NotFoundError("That database isn't there");
  if (row.functionsAt) return;
  await createLiveLogin(loginOf(row));
  await prisma.projectDatabase.update({
    where: { id: row.id },
    data: { functionsAt: new Date() },
  });
}
