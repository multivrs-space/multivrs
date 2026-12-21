import "server-only";
import { DescribeTasksCommand } from "@aws-sdk/client-ecs";
import { ConflictError, ValidationError } from "@multivrs/error-utils";
import type { ProjectDatabase, ProjectDatabaseRestore } from "@prisma/client";
import {
  DATABASE_IDLE_DAYS,
  type DashboardDatabase,
} from "@/features/dashboard/types/database.types";
import { databaseJobs } from "@/lib/databases/aws";
import { prepareDataApi } from "@/lib/databases/data-api";
import {
  deleteArchives,
  dumpExists,
  dumpTime,
  isArchiveKey,
  jobsConfigured,
  newArchiveKey,
  startDatabaseJob,
} from "@/lib/databases/jobs";
import {
  connectionString,
  createServerDatabase,
  dropServerDatabase,
  setServerDatabaseLogin,
} from "@/lib/databases/postgres-server";
import {
  type DatabaseServer,
  databaseServers,
  isFreeServer,
  serverById,
  serverFor,
  serverPlace,
} from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import { encryptEnvironmentValue } from "@/lib/services/environment-crypto.service";
import { logWarning } from "@/lib/services/logger.service";
import { createNotification } from "@/lib/services/notification.service";
import {
  type DatabaseRow,
  findDatabase,
  loginOf,
  provisionDatabase,
  savedVariable,
  toDashboard,
} from "@/lib/services/project-database.service";
import {
  assertDatabaseAddOn,
  billingSubjectOf,
} from "@/lib/services/project-database-plan.service";

/**
 * What happens to a database besides being used. A free one nobody uses is
 * paused: its login is turned off. If it stays paused, its data moves to
 * backup storage and its place on the server is given back. Resuming undoes
 * either. Moving one to a paid server is the same trip, ending elsewhere.
 *
 * Every step first claims the row in a state only one run can take it from,
 * so two runs at once, or a person resuming meanwhile, can't cross over.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long a paused database stays on the server before it's archived. */
const KEEP_PAUSED_MS = 30 * DAY_MS;
/** An archive that hasn't appeared after this long is started again. */
const ARCHIVE_GIVE_UP_MS = HOUR_MS;
/** A job still running after this long has died without saying so. */
const JOB_GIVE_UP_MS = 6 * HOUR_MS;

/** Change the row if it's still in `from`; false when something else got there. */
async function claim(
  id: string,
  from: { status: string; archiveKey?: string | null },
  data: Parameters<typeof prisma.projectDatabase.updateMany>[0]["data"],
): Promise<boolean> {
  const { count } = await prisma.projectDatabase.updateMany({
    where: { id, ...from },
    data,
  });
  return count === 1;
}

async function notifyOwner(
  row: ProjectDatabase,
  title: string,
  message: string,
) {
  await createNotification({
    userId: row.ownerId,
    type: "warning",
    title,
    message,
  }).catch((error) => logWarning("databases.notify_failed", error));
}

/** Turn the login off. Anything that connects is refused until it's resumed. */
async function pause(row: ProjectDatabase, now: Date): Promise<boolean> {
  const paused = { status: "paused", pausedAt: now, archiveKey: null };
  if (!(await claim(row.id, { status: "ready" }, paused))) return false;
  try {
    const server = serverById(row.serverId);
    await setServerDatabaseLogin(server, row.databaseName, false);
  } catch (error) {
    await claim(row.id, { status: "paused" }, { status: "ready" });
    throw error;
  }
  return true;
}

/**
 * Pause a free database that has gone unused, telling its owner a day before
 * and when it happens. `measuredAt` is the reading before this one.
 */
export async function pauseIfIdle(
  row: ProjectDatabase,
  now: Date,
): Promise<boolean> {
  if (row.status !== "ready" || !row.lastActiveAt) return false;
  const idle = now.getTime() - row.lastActiveAt.getTime();
  const limit = DATABASE_IDLE_DAYS * DAY_MS;
  if (idle >= limit) {
    if (!(await pause(row, now))) return false;
    await notifyOwner(
      row,
      `${row.name} is paused`,
      `Nothing used this free database for ${DATABASE_IDLE_DAYS} days. Its data is safe; resume it from its page to use it again.`,
    );
    return true;
  }
  const before =
    (row.measuredAt ?? row.lastActiveAt).getTime() - row.lastActiveAt.getTime();
  if (idle >= limit - DAY_MS && before < limit - DAY_MS) {
    await notifyOwner(
      row,
      `${row.name} will be paused tomorrow`,
      "Nothing has used this free database for 6 days. Connect to it, or open its page, to keep it running.",
    );
  }
  return false;
}

async function startArchive(row: ProjectDatabase, now: Date): Promise<boolean> {
  const server = serverById(row.serverId);
  if (!jobsConfigured(server)) return false;
  const archiveKey = newArchiveKey(row.databaseName, now);
  const from = { status: "paused", archiveKey: null };
  if (!(await claim(row.id, from, { archiveKey }))) return false;
  try {
    await startDatabaseJob(server, "archive", {
      ARCHIVE_KEY: archiveKey,
      TARGET_DATABASE: row.databaseName,
    });
  } catch (error) {
    await claim(row.id, { status: "paused", archiveKey }, { archiveKey: null });
    throw error;
  }
  return true;
}

/** Once the data is stored, take the database off the server. */
async function finishArchive(row: ProjectDatabase): Promise<boolean> {
  const from = { status: "paused", archiveKey: row.archiveKey };
  if (!(await claim(row.id, from, { status: "archived" }))) return false;
  // If this fails the hourly run removes it, and resuming replaces it.
  await dropServerDatabase(loginOf(row)).catch((error) =>
    logWarning("databases.archive_drop_failed", error),
  );
  return true;
}

/** Put an archived database back, on its own server or the one it's moving to. */
async function startUnarchive(
  row: ProjectDatabase,
  server: DatabaseServer,
): Promise<boolean> {
  const { archiveKey } = row;
  if (!archiveKey) throw new Error("An archived database without its archive");
  const from = { status: "archived", archiveKey };
  const restoring = { status: "restoring", serverId: server.id };
  if (!(await claim(row.id, from, restoring))) return false;
  const login = { ...loginOf(row), server };
  try {
    await dropServerDatabase(login);
    await createServerDatabase(login);
    const taskArn = await startDatabaseJob(server, "restore", {
      SOURCE_KEY: archiveKey,
      TARGET_DATABASE: row.databaseName,
    });
    await prisma.projectDatabaseRestore.create({
      data: {
        sourceDatabaseId: row.id,
        sourceKey: archiveKey,
        targetDatabaseId: row.id,
        requestedBy: row.ownerId,
        taskArn,
      },
    });
  } catch (error) {
    await dropServerDatabase(login).catch(() => undefined);
    await claim(
      row.id,
      { status: "restoring" },
      { status: "archived", serverId: row.serverId, moveToServerId: null },
    );
    throw error;
  }
  return true;
}

/** Give the automatic API its permissions back; a dump doesn't carry them. */
async function reopenApi(row: ProjectDatabase) {
  if (!row.apiKey) return;
  await prepareDataApi(loginOf(row)).catch((error) =>
    logWarning("databases.api_reopen_failed", error),
  );
}

/** The database is back: forget its archive, and follow it if it moved. */
async function finishUnarchive(databaseId: string) {
  const running = {
    status: "ready",
    archiveKey: null,
    pausedAt: null,
    moveToServerId: null,
    readOnlyReason: null,
    lastActiveAt: new Date(),
    activityCount: null,
  };
  if (!(await claim(databaseId, { status: "restoring" }, running))) return;
  const row = await prisma.projectDatabase.findUniqueOrThrow({
    where: { id: databaseId },
  });
  await reopenApi(row);
  // It may live on another server now, so the saved address has changed.
  const variable = await savedVariable(row);
  if (variable) {
    await prisma.environmentVariable.update({
      where: { id: variable.id },
      data: encryptEnvironmentValue(connectionString(loginOf(row))),
    });
  }
  await deleteArchives(row.databaseName).catch((error) =>
    logWarning("databases.archive_delete_failed", error),
  );
}

/** It couldn't be put back. The archive still has everything, so it stays paused. */
async function failUnarchive(databaseId: string) {
  const row = await prisma.projectDatabase.findUnique({
    where: { id: databaseId },
  });
  if (!row) return;
  const from = { status: "restoring" };
  const back = { status: "archived", moveToServerId: null };
  if (!(await claim(databaseId, from, back))) return;
  await dropServerDatabase(loginOf(row)).catch(() => undefined);
  await notifyOwner(
    row,
    `${row.name} didn't start`,
    "Its data is safe and it's still paused. Resume it to try again.",
  );
}

/** Bring running loads up to date with their jobs. */
export async function refreshRestores(restores: ProjectDatabaseRestore[]) {
  const jobs = databaseJobs();
  const running = restores.filter((restore) => restore.status === "running");
  if (!jobs || !running.length) return;
  const arns = running.flatMap((restore) =>
    restore.taskArn ? [restore.taskArn] : [],
  );
  const described = arns.length
    ? await jobs.client.send(
        new DescribeTasksCommand({ cluster: jobs.cluster, tasks: arns }),
      )
    : { tasks: [] };
  for (const restore of running) {
    const task = described.tasks?.find(
      (candidate) => candidate.taskArn === restore.taskArn,
    );
    let error: string | null;
    if (task?.lastStatus === "STOPPED") {
      const exitCode = task.containers?.[0]?.exitCode;
      error =
        exitCode === 0
          ? null
          : exitCode === undefined
            ? "The restore couldn't start."
            : "The data couldn't be loaded into the database.";
    } else if (
      !task &&
      Date.now() - restore.createdAt.getTime() > JOB_GIVE_UP_MS
    ) {
      error = "The restore stopped without finishing.";
    } else {
      continue;
    }
    const outcome = {
      status: error === null ? "succeeded" : "failed",
      error,
      finishedAt: task?.stoppedAt ?? new Date(),
    };
    // The database first: if that fails, the next look settles it again.
    if (!isArchiveKey(restore.sourceKey)) {
      await claim(
        restore.targetDatabaseId,
        { status: "restoring" },
        { status: error === null ? "ready" : "error" },
      );
      const target = await prisma.projectDatabase.findUnique({
        where: { id: restore.targetDatabaseId },
      });
      if (target && error === null) await reopenApi(target);
    } else if (error === null) {
      await finishUnarchive(restore.targetDatabaseId);
    } else {
      await failUnarchive(restore.targetDatabaseId);
    }
    await prisma.projectDatabaseRestore.update({
      where: { id: restore.id },
      data: outcome,
    });
    Object.assign(restore, outcome);
  }
}

/**
 * Take a database one step further if it's on its way somewhere. Runs
 * hourly, and when its page is open so people needn't wait for the hour.
 * Resolves to whether anything changed.
 */
export async function advanceDatabase(
  row: ProjectDatabase,
  now = new Date(),
): Promise<boolean> {
  if (row.status === "restoring") {
    const restores = await prisma.projectDatabaseRestore.findMany({
      where: { targetDatabaseId: row.id, status: "running" },
    });
    await refreshRestores(restores);
    return restores.some((restore) => restore.status !== "running");
  }
  if (row.status === "archived" && row.moveToServerId) {
    return startUnarchive(row, serverById(row.moveToServerId));
  }
  if (row.status !== "paused") return false;
  if (row.archiveKey) {
    if (await dumpExists(row.archiveKey)) {
      if (!(await finishArchive(row))) return false;
      return row.moveToServerId
        ? startUnarchive(row, serverById(row.moveToServerId))
        : true;
    }
    const started = dumpTime(row.archiveKey)?.getTime() ?? 0;
    if (now.getTime() - started < ARCHIVE_GIVE_UP_MS) return false;
    const from = { status: "paused", archiveKey: row.archiveKey };
    return claim(row.id, from, { archiveKey: null });
  }
  const pausedFor = now.getTime() - (row.pausedAt ?? now).getTime();
  if (!row.moveToServerId && pausedFor < KEEP_PAUSED_MS) return false;
  return startArchive(row, now);
}

/**
 * Take an opened database a step further, and its other side with it: both
 * move together, and only one of them is being looked at.
 */
export async function advanceOpened(row: DatabaseRow): Promise<boolean> {
  const siblingId = row.productionId ?? row.development?.id;
  const sibling =
    siblingId && row.moveToServerId
      ? await prisma.projectDatabase.findUnique({ where: { id: siblingId } })
      : null;
  if (sibling) {
    await advanceDatabase(sibling).catch((error) =>
      logWarning("databases.advance_failed", error),
    );
  }
  // Moving on is a bonus here; the hourly run does it anyway.
  return advanceDatabase(row).catch((error) => {
    logWarning("databases.advance_failed", error);
    return false;
  });
}

/** Start a paused database again: at once, or after loading its data back. */
export async function resumeDatabase(
  userId: string,
  databaseId: string,
): Promise<void> {
  const row = await findDatabase(userId, databaseId, "update");
  if (row.moveToServerId) {
    throw new ConflictError(
      "This database is being moved. It starts by itself.",
    );
  }
  if (row.status === "archived") {
    await startUnarchive(row, serverById(row.serverId));
    return;
  }
  if (row.status !== "paused") return;
  const running = {
    status: "ready",
    pausedAt: null,
    archiveKey: null,
    lastActiveAt: new Date(),
    activityCount: null,
  };
  if (!(await claim(row.id, { status: "paused" }, running))) {
    throw new ConflictError("This database just changed. Try again.");
  }
  try {
    const server = serverById(row.serverId);
    await setServerDatabaseLogin(server, row.databaseName, true);
  } catch (error) {
    const { pausedAt, archiveKey } = row;
    const paused = { status: "paused", pausedAt, archiveKey };
    await claim(row.id, { status: "ready" }, paused);
    throw error;
  }
}

/**
 * Move a free database, with its Development side, to a server for accounts
 * with the add-on: the same Postgres version if there is one. It's offline
 * meanwhile, and its address changes.
 */
export async function moveToPaidServer(
  userId: string,
  databaseId: string,
): Promise<void> {
  const opened = await findDatabase(userId, databaseId, "update");
  await assertDatabaseAddOn(billingSubjectOf(opened));
  const id = opened.productionId ?? opened.id;
  const sides = await prisma.projectDatabase.findMany({
    where: { OR: [{ id }, { productionId: id }] },
  });
  for (const row of sides) {
    if (!isFreeServer(row.serverId) || row.moveToServerId) continue;
    if (row.status === "restoring" || row.status === "error") {
      throw new ConflictError("Wait until it's ready, then move it.");
    }
  }
  const { location, version } = serverPlace(opened.serverId);
  const sameKind = databaseServers().some(
    (server) =>
      server.plan === "paid" &&
      server.location === location &&
      server.version === version,
  );
  const target = sameKind
    ? serverFor("paid", location, version)
    : serverFor("paid");
  if (!jobsConfigured(target) || !jobsConfigured(serverById(opened.serverId))) {
    throw new ValidationError("Databases can't be moved in this environment");
  }
  const now = new Date();
  for (const row of sides) {
    if (!isFreeServer(row.serverId) || row.moveToServerId) continue;
    if (row.status === "ready") await pause(row, now);
    const moving = await prisma.projectDatabase.update({
      where: { id: row.id },
      data: { moveToServerId: target.id },
    });
    await advanceDatabase(moving, now);
  }
}

/**
 * Give a database its Development side: a database and login of its own on
 * the same server, empty or with Production's tables but none of its rows.
 */
export async function addDevelopmentDatabase(
  userId: string,
  databaseId: string,
  copyTables: boolean,
): Promise<DashboardDatabase> {
  const production = await findDatabase(userId, databaseId, "update");
  if (production.productionId || production.development) {
    throw new ConflictError("This database already has a Development side");
  }
  if (production.status !== "ready") {
    throw new ConflictError("Wait until Production is ready, then add it.");
  }
  const server = serverById(production.serverId);
  if (copyTables && !jobsConfigured(server)) {
    throw new ValidationError("Tables can't be copied in this environment");
  }
  const { row, login } = await provisionDatabase({
    ownerId: production.ownerId,
    projectId: production.projectId,
    name: production.name,
    environmentKey: null,
    server,
    productionId: production.id,
    status: copyTables ? "restoring" : "ready",
  });
  if (!copyTables) return toDashboard(row);
  try {
    const taskArn = await startDatabaseJob(server, "copy-tables", {
      SOURCE_DATABASE: production.databaseName,
      TARGET_DATABASE: row.databaseName,
    });
    await prisma.projectDatabaseRestore.create({
      data: {
        sourceDatabaseId: production.id,
        sourceKey: "tables",
        targetDatabaseId: row.id,
        requestedBy: userId,
        taskArn,
      },
    });
  } catch (error) {
    await dropServerDatabase(login).catch(() => undefined);
    await prisma.projectDatabase.delete({ where: { id: row.id } });
    throw error;
  }
  return toDashboard(row);
}
