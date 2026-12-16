import "server-only";
import { DescribeTasksCommand, RunTaskCommand } from "@aws-sdk/client-ecs";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConfigurationError, ValidationError } from "@multivrs/error-utils";
import type { ProjectDatabaseRestore } from "@prisma/client";
import type {
  DatabaseBackup,
  DatabaseBackups,
  DatabaseRestore,
} from "@/features/dashboard/types/database.types";
import { backupStore, databaseJobs } from "@/lib/databases/aws";
import { dropServerDatabase } from "@/lib/databases/postgres-server";
import { serverById } from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import { assertResourceAvailable } from "@/lib/services/billing-entitlement.service";
import {
  assertDatabaseAddOn,
  billingSubjectOf,
  canEditDatabase,
  findDatabase,
  loginOf,
  provisionDatabase,
} from "@/lib/services/project-database.service";

/** Dumps are written as `<database>/<YYYY-MM-DDTHHMMSSZ>.dump`. */
const DUMP_KEY =
  /^(db_[0-9a-f]{12})\/(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.dump$/;
const DOWNLOAD_SECONDS = 300;
/** A restore still running after this long has died without saying so. */
const RESTORE_GIVE_UP_MS = 6 * 60 * 60 * 1000;
const MAX_LISTED = 100;

function dumpTime(key: string): Date | null {
  const match = DUMP_KEY.exec(key);
  if (!match) return null;
  const [, , year, month, day, hour, minute, second] = match;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

/** The key, if it names a dump of this database. */
function assertDumpOf(databaseName: string, key: string) {
  if (DUMP_KEY.exec(key)?.[1] !== databaseName) {
    throw new ValidationError("That backup doesn't belong to this database");
  }
}

function requireStore() {
  const store = backupStore();
  if (!store) throw new ConfigurationError("Backups aren't set up here");
  return store;
}

async function listDumps(databaseName: string): Promise<DatabaseBackup[]> {
  const store = requireStore();
  const backups: DatabaseBackup[] = [];
  let token: string | undefined;
  do {
    const page = await store.client.send(
      new ListObjectsV2Command({
        Bucket: store.bucket,
        Prefix: `${databaseName}/`,
        ContinuationToken: token,
      }),
    );
    for (const object of page.Contents ?? []) {
      const at = object.Key ? dumpTime(object.Key) : null;
      if (!object.Key || !at) continue;
      backups.push({
        key: object.Key,
        at: at.toISOString(),
        sizeBytes: object.Size ?? 0,
      });
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return backups.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_LISTED);
}

/** Bring running restores up to date with their jobs. */
async function refreshRestores(restores: ProjectDatabaseRestore[]) {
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
    let outcome: {
      status: "succeeded" | "failed";
      error: string | null;
    } | null = null;
    if (task?.lastStatus === "STOPPED") {
      const exitCode = task.containers?.[0]?.exitCode;
      outcome =
        exitCode === 0
          ? { status: "succeeded", error: null }
          : {
              status: "failed",
              error:
                exitCode === undefined
                  ? "The restore couldn't start."
                  : "The backup couldn't be loaded into the new database.",
            };
    } else if (
      !task &&
      Date.now() - restore.createdAt.getTime() > RESTORE_GIVE_UP_MS
    ) {
      outcome = {
        status: "failed",
        error: "The restore stopped without finishing.",
      };
    }
    if (!outcome) continue;
    const finishedAt = task?.stoppedAt ?? new Date();
    await prisma.$transaction([
      prisma.projectDatabaseRestore.update({
        where: { id: restore.id },
        data: { status: outcome.status, error: outcome.error, finishedAt },
      }),
      prisma.projectDatabase.updateMany({
        where: { id: restore.targetDatabaseId, status: "restoring" },
        data: { status: outcome.status === "succeeded" ? "ready" : "error" },
      }),
    ]);
    Object.assign(restore, { ...outcome, finishedAt });
  }
}

export async function databaseBackupsOf(
  userId: string,
  databaseId: string,
): Promise<DatabaseBackups> {
  const row = await findDatabase(userId, databaseId, "read");
  const canEdit = await canEditDatabase(userId, row);
  if (!backupStore()) {
    return { configured: false, backups: [], restores: [], canEdit };
  }
  const [backups, restores] = await Promise.all([
    listDumps(row.databaseName),
    prisma.projectDatabaseRestore.findMany({
      where: { sourceDatabaseId: row.id },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);
  await refreshRestores(restores);
  const targets = await prisma.projectDatabase.findMany({
    where: { id: { in: restores.map((restore) => restore.targetDatabaseId) } },
    select: { id: true, name: true },
  });
  return {
    configured: true,
    backups,
    restores: restores.map(
      (restore): DatabaseRestore => ({
        id: restore.id,
        status:
          restore.status === "succeeded" || restore.status === "failed"
            ? restore.status
            : "running",
        backupAt: dumpTime(restore.sourceKey)?.toISOString() ?? null,
        error: restore.error,
        createdAt: restore.createdAt.toISOString(),
        finishedAt: restore.finishedAt?.toISOString() ?? null,
        target:
          targets.find((target) => target.id === restore.targetDatabaseId) ??
          null,
      }),
    ),
    canEdit,
  };
}

/** A short-lived link to download one dump. A dump holds every row, so it needs edit access. */
export async function backupDownloadUrl(
  userId: string,
  databaseId: string,
  key: string,
): Promise<string> {
  const row = await findDatabase(userId, databaseId, "update");
  assertDumpOf(row.databaseName, key);
  const store = requireStore();
  const at =
    dumpTime(key)?.toISOString().slice(0, 16).replace(":", "") ?? "backup";
  return getSignedUrl(
    store.client,
    new GetObjectCommand({
      Bucket: store.bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${row.name}-${at}.dump"`,
    }),
    { expiresIn: DOWNLOAD_SECONDS },
  );
}

function restoredName(name: string, at: Date): string {
  const stamp = at.toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const suffix = `-restored-${stamp.slice(0, 8)}-${stamp.slice(8)}`;
  return `${name.slice(0, 48 - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/**
 * Load a dump into a new database in the same project, leaving the original
 * untouched. The load runs as a job; the new database reads "restoring"
 * until it finishes.
 */
export async function restoreBackup(
  userId: string,
  databaseId: string,
  key: string,
): Promise<{ restoreId: string; databaseId: string }> {
  const row = await findDatabase(userId, databaseId, "update");
  assertDumpOf(row.databaseName, key);
  const at = dumpTime(key);
  const jobs = databaseJobs();
  // A restore lands on the same server as the database it came from.
  const server = serverById(row.serverId);
  const taskDefinition = server.backupTaskDefinition;
  if (!jobs || !at || !taskDefinition) {
    throw new ConfigurationError("Restores aren't set up here");
  }
  await assertDatabaseAddOn(billingSubjectOf(row));

  // The copy lands beside the original: in its project, or on its account.
  const scope = row.projectId
    ? { projectId: row.projectId }
    : { ownerId: row.ownerId, projectId: null };
  const count = await prisma.projectDatabase.count({ where: scope });
  await assertResourceAvailable({
    current: count,
    projectId: row.projectId,
    resource: "databases",
    userId: row.projectId ? userId : row.ownerId,
  });
  const exists = await prisma.projectDatabase.findFirst({
    where: { ...scope, name: restoredName(row.name, at) },
    select: { id: true },
  });
  if (exists) {
    throw new ValidationError(
      "This backup was already restored. Open that database instead.",
    );
  }

  const { row: target, login } = await provisionDatabase({
    ownerId: row.ownerId,
    projectId: row.projectId,
    name: restoredName(row.name, at),
    environmentKey: null,
    server,
    status: "restoring",
  });
  const restore = await prisma.projectDatabaseRestore.create({
    data: {
      sourceDatabaseId: row.id,
      sourceKey: key,
      targetDatabaseId: target.id,
      requestedBy: userId,
    },
  });

  try {
    const started = await jobs.client.send(
      new RunTaskCommand({
        cluster: jobs.cluster,
        taskDefinition,
        launchType: "FARGATE",
        count: 1,
        startedBy: `restore-${restore.id}`.slice(0, 36),
        networkConfiguration: {
          awsvpcConfiguration: {
            subnets: jobs.subnets,
            securityGroups: [jobs.securityGroup],
            assignPublicIp: "ENABLED",
          },
        },
        overrides: {
          containerOverrides: [
            {
              name: "jobs",
              command: ["restore"],
              environment: [
                { name: "SOURCE_KEY", value: key },
                { name: "TARGET_DATABASE", value: login.databaseName },
              ],
            },
          ],
        },
      }),
    );
    const taskArn = started.tasks?.[0]?.taskArn;
    if (!taskArn)
      throw new Error(started.failures?.[0]?.reason ?? "No job started");
    await prisma.projectDatabaseRestore.update({
      where: { id: restore.id },
      data: { taskArn },
    });
  } catch {
    // Nothing was loaded, so the empty database goes rather than lingers.
    await dropServerDatabase(loginOf(target)).catch(() => undefined);
    await prisma.projectDatabase
      .delete({ where: { id: target.id } })
      .catch(() => undefined);
    throw new ConfigurationError(
      "The restore couldn't be started. Try again in a minute.",
    );
  }
  return { restoreId: restore.id, databaseId: target.id };
}
