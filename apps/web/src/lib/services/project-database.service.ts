import "server-only";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@multivrs/error-utils";
import type { ProjectDatabase } from "@prisma/client";
import { after } from "next/server";
import type { z } from "zod";
import { databaseLocationLabel } from "@/features/dashboard/constants/database-options";
import type {
  DashboardDatabase,
  DatabaseDetail,
} from "@/features/dashboard/types/database.types";
import { deleteArchives, jobsConfigured } from "@/lib/databases/jobs";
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
  isFreeServer,
  serverById,
  serverFor,
  serverPlace,
} from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import type { createDatabaseSchema } from "@/lib/schemas/database.schemas";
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
import { advanceOpened } from "@/lib/services/project-database-lifecycle.service";
import {
  assertDatabaseAllowed,
  billingSubjectOf,
  databaseEntitlements,
  databasePlan,
  planOf,
  storageOf,
} from "@/lib/services/project-database-plan.service";
import { recordQueryRun } from "@/lib/services/project-database-queries.service";

type CreateInput = z.infer<typeof createDatabaseSchema>;

/** What the dashboard shows of a database besides its own columns. */
export const DATABASE_INCLUDE = {
  project: { select: { id: true, name: true, slug: true, ownerId: true } },
  development: { select: { id: true } },
} as const;
export type DatabaseRow = ProjectDatabase & {
  project: { id: string; name: string; slug: string; ownerId: string } | null;
  development: { id: string } | null;
};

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
  if (row.moveToServerId) return "moving";
  if (row.status === "archived") return "paused";
  if (
    row.status === "error" ||
    row.status === "restoring" ||
    row.status === "paused"
  ) {
    return row.status;
  }
  return "ready";
}

export function toDashboard(row: Row): DashboardDatabase {
  const { location, version } = serverPlace(row.serverId);
  return {
    id: row.id,
    name: row.name,
    status: statusOf(row),
    environmentKey: row.environmentKey,
    createdAt: row.createdAt.toISOString(),
    project: row.project
      ? { id: row.project.id, name: row.project.name, slug: row.project.slug }
      : null,
    environment: row.productionId ? "development" : "production",
    siblingId: row.productionId ?? row.development?.id ?? null,
    plan: isFreeServer(row.serverId) ? "free" : "paid",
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
    include: DATABASE_INCLUDE,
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
    where: {
      // Development is reached from its Production one.
      productionId: null,
      ...(ownAccount
        ? { OR: [inProjects, { ownerId, projectId: null }] }
        : inProjects),
    },
    include: DATABASE_INCLUDE,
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
  const plan = await databasePlan(subject);
  const environmentKey = project ? (input.environmentKey ?? null) : null;
  const scope = project
    ? { projectId: project.id }
    : { ownerId, projectId: null };
  const [taken, keyTaken] = await Promise.all([
    prisma.projectDatabase.findFirst({
      where: { ...scope, name: input.name },
      select: { id: true },
    }),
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
  await assertDatabaseAllowed(subject, plan);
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
    server: serverFor(plan, input.location, input.postgresVersion),
  });
  const { login } = created;
  let row = created.row;
  const development = input.development
    ? await provisionDatabase({
        ownerId,
        projectId: row.projectId,
        name: row.name,
        environmentKey: null,
        server: login.server,
        productionId: row.id,
      })
        // The database works without it, and it can be added later.
        .catch(() => null)
    : null;
  if (development) row = { ...row, development: { id: development.row.id } };

  if (project && environmentKey) {
    await saveEnvironmentVariable(userId, project.id, {
      key: environmentKey,
      // Production's data stays off people's computers once there's a
      // Development database to use there.
      targets: development
        ? ["preview", "production"]
        : ["development", "preview", "production"],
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
  /** Set for the Development side of an existing database. */
  productionId?: string;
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
        environment: input.productionId ? "development" : "production",
        productionId: input.productionId ?? null,
        lastActiveAt: new Date(),
      },
      include: DATABASE_INCLUDE,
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
  let row = await findDatabase(userId, databaseId, "read");
  if (await advanceOpened(row)) {
    row = await findDatabase(userId, databaseId, "read");
  }
  const [canEdit, entitlements] = await Promise.all([
    canEditDatabase(userId, row),
    databaseEntitlements(billingSubjectOf(row)),
  ]);
  const login = loginOf(row);
  const stats =
    statusOf(row) === "ready"
      ? await databaseStats(login).catch(() => null)
      : null;
  return {
    ...toDashboard(row),
    connection: {
      ...connectionParts(login),
      url: canEdit ? connectionString(login) : null,
    },
    stats,
    storage: await storageOf(row, entitlements, stats?.bytes),
    canEdit,
    canMove:
      isFreeServer(row.serverId) &&
      planOf(entitlements.context) === "paid" &&
      jobsConfigured(login.server),
    canCopyTables: jobsConfigured(login.server),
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
 * Move a database to another project of its account, or to none, with its
 * Development side. Its variable leaves the old project with it.
 */
export async function moveDatabaseToProject(
  userId: string,
  databaseId: string,
  projectId: string | null,
): Promise<{ databaseId: string; leftProjectId: string | null }> {
  const found = await findDatabase(userId, databaseId, "update");
  const row = found.productionId
    ? await findDatabase(userId, found.productionId, "update")
    : found;
  if (row.projectId === projectId) {
    return { databaseId: row.id, leftProjectId: null };
  }
  if (projectId) {
    const project = await getProject(userId, projectId, "update");
    if (project.ownerId !== row.ownerId) {
      throw new ValidationError("That project belongs to another account");
    }
  } else if (!(await canUseAccount(userId, row.ownerId, "update"))) {
    // Without a project it's the account's, so it takes the account's access.
    throw new NotFoundError("Database not found");
  }
  const taken = await prisma.projectDatabase.findFirst({
    where: {
      name: row.name,
      ownerId: row.ownerId,
      productionId: null,
      projectId,
    },
    select: { id: true },
  });
  if (taken) {
    throw new ConflictError(`There's already a database called ${row.name}`);
  }
  const variable = await savedVariable(row);
  await prisma.$transaction([
    prisma.projectDatabase.updateMany({
      where: { OR: [{ id: row.id }, { productionId: row.id }] },
      data: { environmentKey: null, projectId },
    }),
    ...(variable
      ? [prisma.environmentVariable.delete({ where: { id: variable.id } })]
      : []),
  ]);
  return { databaseId: row.id, leftProjectId: row.projectId };
}

/**
 * Remove the database from the server for good, with its Development side,
 * and its environment variable if that still holds its connection string.
 */
export async function deleteProjectDatabase(
  userId: string,
  databaseId: string,
) {
  const row = await findDatabase(userId, databaseId, "update");
  const development = await prisma.projectDatabase.findUnique({
    where: { productionId: row.id },
  });
  // Development first: if its server fails, nothing has been lost.
  for (const side of development ? [development, row] : [row]) {
    await dropServerDatabase(loginOf(side));
    await deleteArchives(side.databaseName).catch(() => undefined);
    await prisma.projectDatabase.delete({ where: { id: side.id } });
  }
  const variable = await savedVariable(row);
  if (variable) {
    await prisma.environmentVariable.delete({ where: { id: variable.id } });
  }
}

/** The project variable that still connects as this database's login. */
export async function savedVariable(row: ProjectDatabase) {
  if (!row.environmentKey || !row.projectId) return null;
  const variable = await prisma.environmentVariable.findUnique({
    where: {
      projectId_key: { projectId: row.projectId, key: row.environmentKey },
    },
  });
  if (!variable) return null;
  const value = decryptEnvironmentValue(variable);
  return value.startsWith(`postgresql://${row.roleName}:`) ? variable : null;
}
