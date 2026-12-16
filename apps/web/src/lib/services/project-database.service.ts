import "server-only";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@multivrs/error-utils";
import type { ProjectDatabase } from "@prisma/client";
import { after } from "next/server";
import type { z } from "zod";
import { databaseLocationLabel } from "@/features/dashboard/constants/database-options";
import type {
  DashboardDatabase,
  DatabaseDetail,
  DatabaseStorage,
} from "@/features/dashboard/types/database.types";
import {
  connectionParts,
  connectionString,
  createServerDatabase,
  type DatabaseLogin,
  databaseStats,
  dropServerDatabase,
  listDatabaseTables,
  newDatabaseLogin,
  runDatabaseQuery,
} from "@/lib/databases/postgres-server";
import {
  type DatabaseServer,
  serverById,
  serverFor,
} from "@/lib/databases/servers";
import { hasAddOn, resourceLimit } from "@/lib/payments/billing-calculation";
import { prisma } from "@/lib/prisma";
import type { createDatabaseSchema } from "@/lib/schemas/database.schemas";
import {
  assertResourceAvailable,
  resolveBillingEntitlements,
} from "@/lib/services/billing-entitlement.service";
import { accountOwnerIdForSlug } from "@/lib/services/dashboard-scope.service";
import {
  decryptEnvironmentValue,
  encryptEnvironmentValue,
} from "@/lib/services/environment-crypto.service";
import { saveEnvironmentVariable } from "@/lib/services/environment-variable.service";
import {
  canProject,
  getProject,
  type ProjectAction,
} from "@/lib/services/project.service";
import { projectAccessWhere } from "@/lib/services/project-access";
import { recordQueryRun } from "@/lib/services/project-database-queries.service";

type CreateInput = z.infer<typeof createDatabaseSchema>;

const PROJECT_SELECT = {
  select: { id: true, name: true, slug: true, ownerId: true },
};
export type DatabaseRow = ProjectDatabase & {
  project: { id: string; name: string; slug: string; ownerId: string } | null;
};

/** What a database is billed under: its project, or its account. */
export function billingSubjectOf(row: {
  ownerId: string;
  projectId: string | null;
}) {
  return { id: row.projectId, ownerId: row.ownerId };
}

/** Whether the viewer may do `action` in an account: its owner, or its team. */
export async function canUseAccount(
  userId: string,
  ownerId: string,
  action: ProjectAction,
): Promise<boolean> {
  if (userId === ownerId) return true;
  const member = await prisma.member.findFirst({
    where: { userId, organization: { accountOwnerId: ownerId } },
    select: { role: true },
  });
  return Boolean(member && canProject(member.role, action));
}
type Row = DatabaseRow;

function statusOf(row: ProjectDatabase): DashboardDatabase["status"] {
  if (row.status === "error" || row.status === "restoring") return row.status;
  return "ready";
}

function toDashboard(row: Row): DashboardDatabase {
  return {
    id: row.id,
    name: row.name,
    status: statusOf(row),
    environmentKey: row.environmentKey,
    createdAt: row.createdAt.toISOString(),
    project: row.project
      ? { id: row.project.id, name: row.project.name, slug: row.project.slug }
      : null,
    ...placeOf(row.serverId),
  };
}

/** Location and version from a server id such as "iad1-pg17". */
function placeOf(serverId: string) {
  const [location = "", version = ""] = serverId.split("-pg");
  return {
    location: databaseLocationLabel(location),
    postgresVersion: version,
  };
}

export function loginOf(row: ProjectDatabase): DatabaseLogin {
  return {
    databaseName: row.databaseName,
    roleName: row.roleName,
    password: decryptEnvironmentValue({
      authTag: row.authTag,
      encryptedValue: row.encryptedPassword,
      iv: row.iv,
    }),
    server: serverById(row.serverId),
  };
}

/** Whether the viewer may do `action` on a database: through its project, or its account. */
async function mayUseDatabase(
  userId: string,
  row: ProjectDatabase,
  action: ProjectAction,
): Promise<boolean> {
  if (!row.projectId) return canUseAccount(userId, row.ownerId, action);
  return getProject(userId, row.projectId, action)
    .then(() => true)
    .catch(() => false);
}

/** The database, if the viewer may do `action` on it. */
export async function findDatabase(
  userId: string,
  databaseId: string,
  action: ProjectAction,
): Promise<Row> {
  const row = await prisma.projectDatabase.findUnique({
    where: { id: databaseId },
    include: { project: PROJECT_SELECT },
  });
  // The same not-found for one the viewer can't reach.
  if (!row || !(await mayUseDatabase(userId, row, action))) {
    throw new NotFoundError("Database not found");
  }
  return row;
}

export async function canEditDatabase(userId: string, row: ProjectDatabase) {
  return mayUseDatabase(userId, row, "update");
}

/**
 * Databases come with the Database add-on, on Pro. Enterprise and
 * whitelisted accounts have it without buying it; Hobby can't have it.
 */
export async function databaseAddOnActive(subject: {
  id: string | null;
  ownerId: string;
}): Promise<boolean> {
  const { context } = await resolveBillingEntitlements(
    subject.ownerId,
    subject.id,
  );
  return hasAddOn(context, "database");
}

export const DATABASE_ADD_ON_REQUIRED =
  "Turn on the Multivrs Database add-on in Billing to create databases.";

export async function assertDatabaseAddOn(subject: {
  id: string | null;
  ownerId: string;
}) {
  if (!(await databaseAddOnActive(subject))) {
    throw new ForbiddenError(DATABASE_ADD_ON_REQUIRED);
  }
}

/** Whether an account (by its URL slug) has the Database add-on. */
export async function accountDatabaseAddOnActive(
  username: string,
): Promise<boolean> {
  const ownerId = await accountOwnerIdForSlug(username);
  if (!ownerId) return false;
  // A project resolves to whoever pays for it, a person or a team.
  const project = await prisma.project.findFirst({
    where: { ownerId },
    select: { id: true, ownerId: true },
  });
  if (project) return databaseAddOnActive(project);
  const { context } = await resolveBillingEntitlements(ownerId);
  return hasAddOn(context, "database");
}

/** The most one database may hold on its plan, or null for no limit. */
export async function databaseStorageLimitBytes(subject: {
  id: string | null;
  ownerId: string;
}): Promise<number | null> {
  const entitlements = await resolveBillingEntitlements(
    subject.ownerId,
    subject.id,
  );
  const megabytes = resourceLimit(entitlements.context, "database_storage_mb");
  return megabytes === null ? null : megabytes * 1024 * 1024;
}

export async function storageOf(
  row: Row,
  liveBytes?: number | null,
): Promise<DatabaseStorage> {
  const measured = row.sizeBytes === null ? null : Number(row.sizeBytes);
  return {
    usedBytes: liveBytes ?? measured,
    limitBytes: await databaseStorageLimitBytes(billingSubjectOf(row)),
    readOnly: row.readOnlyReason !== null,
    readOnlyReason:
      row.readOnlyReason === null
        ? null
        : row.readOnlyReason === "add_on_off"
          ? "add_on"
          : "storage",
  };
}

/**
 * Every database in scope: for the whole account, those of the projects the
 * viewer can open plus the account's own; for a project, just its own.
 */
export async function dashboardDatabases(
  userId: string,
  username: string,
  projectSlug?: string,
): Promise<DashboardDatabase[]> {
  const ownerId = await accountOwnerIdForSlug(username);
  if (!ownerId) return [];
  const inProjects = {
    project: {
      ownerId,
      OR: projectAccessWhere(userId),
      ...(projectSlug ? { slug: projectSlug } : {}),
    },
  };
  const ownAccount =
    !projectSlug && (await canUseAccount(userId, ownerId, "read"));
  const rows = await prisma.projectDatabase.findMany({
    where: ownAccount
      ? { OR: [inProjects, { ownerId, projectId: null }] }
      : inProjects,
    include: { project: PROJECT_SELECT },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toDashboard);
}

/**
 * Make the database and its login on the server and record it. With a
 * project, it's attached there and (if asked) its connection string is
 * saved to the project's environment variables; without one it belongs to
 * the account.
 */
export async function createProjectDatabase(
  userId: string,
  input: CreateInput,
): Promise<DashboardDatabase> {
  const project = input.projectId
    ? await getProject(userId, input.projectId, "update")
    : null;
  const ownerId =
    project?.ownerId ?? (await accountOwnerIdForSlug(input.account));
  if (
    !ownerId ||
    (!project && !(await canUseAccount(userId, ownerId, "update")))
  ) {
    throw new NotFoundError("Account not found");
  }
  const subject = { id: project?.id ?? null, ownerId };
  await assertDatabaseAddOn(subject);
  const environmentKey = project ? (input.environmentKey ?? null) : null;
  const scope = project
    ? { projectId: project.id }
    : { ownerId, projectId: null };
  const [taken, count, keyTaken] = await Promise.all([
    prisma.projectDatabase.findFirst({
      where: { ...scope, name: input.name },
      select: { id: true },
    }),
    prisma.projectDatabase.count({ where: scope }),
    project && environmentKey
      ? prisma.environmentVariable.findUnique({
          where: {
            projectId_key: { projectId: project.id, key: environmentKey },
          },
          select: { id: true },
        })
      : null,
  ]);
  if (taken) {
    throw new ConflictError(
      project
        ? `${project.name} already has a database called ${input.name}`
        : `You already have a database called ${input.name}`,
    );
  }
  await assertResourceAvailable({
    current: count,
    projectId: project?.id ?? null,
    resource: "databases",
    userId: project ? userId : ownerId,
  });
  if (project && keyTaken) {
    throw new ConflictError(
      `${project.name} already has a ${environmentKey} variable. Pick another name for it.`,
    );
  }

  const created = await provisionDatabase({
    ownerId,
    projectId: project?.id ?? null,
    name: input.name,
    environmentKey,
    server: serverFor(input.location, input.postgresVersion),
  });
  const { login } = created;
  let row = created.row;

  if (project && environmentKey) {
    await saveEnvironmentVariable(userId, project.id, {
      key: environmentKey,
      targets: ["development", "preview", "production"],
      value: connectionString(login),
    }).catch(async () => {
      // The database works; only the variable is missing, so say so.
      await prisma.projectDatabase.update({
        where: { id: row.id },
        data: { environmentKey: null },
      });
      row = { ...row, environmentKey: null };
    });
  }
  return toDashboard(row);
}

/**
 * Make a database and its login on the server and record it. If recording
 * fails the server database is removed again, so neither is left alone.
 */
export async function provisionDatabase(input: {
  ownerId: string;
  projectId: string | null;
  name: string;
  environmentKey: string | null;
  server: DatabaseServer;
  status?: "ready" | "restoring";
}): Promise<{ row: Row; login: DatabaseLogin }> {
  const login = newDatabaseLogin(input.server);
  await createServerDatabase(login);
  try {
    const password = encryptEnvironmentValue(login.password);
    const row = await prisma.projectDatabase.create({
      data: {
        ownerId: input.ownerId,
        projectId: input.projectId,
        name: input.name,
        serverId: input.server.id,
        databaseName: login.databaseName,
        roleName: login.roleName,
        encryptedPassword: password.encryptedValue,
        iv: password.iv,
        authTag: password.authTag,
        environmentKey: input.environmentKey,
        status: input.status ?? "ready",
      },
      include: { project: PROJECT_SELECT },
    });
    return { row, login };
  } catch (error) {
    await dropServerDatabase(login).catch(() => undefined);
    throw error;
  }
}

/** Overview data: connection details, and size when the server answers. */
export async function getDatabaseDetail(
  userId: string,
  databaseId: string,
): Promise<DatabaseDetail> {
  const row = await findDatabase(userId, databaseId, "read");
  const canEdit = await canEditDatabase(userId, row);
  const login = loginOf(row);
  const stats = await databaseStats(login).catch(() => null);
  return {
    ...toDashboard(row),
    connection: {
      ...connectionParts(login),
      url: canEdit ? connectionString(login) : null,
    },
    stats,
    storage: await storageOf(row, stats?.bytes),
    canEdit,
  };
}

export async function listTablesOf(userId: string, databaseId: string) {
  const row = await findDatabase(userId, databaseId, "read");
  return listDatabaseTables(loginOf(row));
}

/**
 * SQL can change data, so it needs the same access as editing. Each run is
 * kept in the person's query history, whether or not it worked.
 */
export async function queryDatabase(
  userId: string,
  databaseId: string,
  sql: string,
) {
  const row = await findDatabase(userId, databaseId, "update");
  const started = performance.now();
  try {
    const result = await runDatabaseQuery(loginOf(row), sql);
    after(() => recordQueryRun(userId, row.id, sql, true, result.durationMs));
    return result;
  } catch (error) {
    const durationMs = Math.round(performance.now() - started);
    after(() => recordQueryRun(userId, row.id, sql, false, durationMs));
    throw error;
  }
}

/**
 * Remove the database from the server for good, and its environment variable
 * if that still holds this database's connection string.
 */
export async function deleteProjectDatabase(
  userId: string,
  databaseId: string,
) {
  const row = await findDatabase(userId, databaseId, "update");
  const login = loginOf(row);
  await dropServerDatabase(login);
  await prisma.projectDatabase.delete({ where: { id: row.id } });
  if (!row.environmentKey || !row.projectId) return;
  const variable = await prisma.environmentVariable.findUnique({
    where: {
      projectId_key: { projectId: row.projectId, key: row.environmentKey },
    },
  });
  if (!variable) return;
  const value = decryptEnvironmentValue(variable);
  if (value === connectionString(login)) {
    await prisma.environmentVariable.delete({ where: { id: variable.id } });
  }
}
