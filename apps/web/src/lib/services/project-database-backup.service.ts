import "server-only";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConfigurationError, ValidationError } from "@multivrs/error-utils";
import type {
  DatabaseBackup,
  DatabaseBackups,
  DatabaseRestore,
} from "@/features/dashboard/types/database.types";
import { backupStore } from "@/lib/databases/aws";
import {
  dumpTime,
  isDumpOf,
  jobsConfigured,
  startDatabaseJob,
} from "@/lib/databases/jobs";
import { dropServerDatabase } from "@/lib/databases/postgres-server";
import { isFreeServer, serverById } from "@/lib/databases/servers";
import { prisma } from "@/lib/prisma";
import {
  canEditDatabase,
  findDatabase,
  loginOf,
  provisionDatabase,
} from "@/lib/services/project-database.service";
import { refreshRestores } from "@/lib/services/project-database-lifecycle.service";
import {
  assertDatabaseAddOn,
  assertDatabaseAllowed,
  billingSubjectOf,
} from "@/lib/services/project-database-plan.service";

const DOWNLOAD_SECONDS = 300;
const MAX_LISTED = 100;

/** The key, if it names a dump of this database. */
function assertDumpOf(databaseName: string, key: string) {
  if (!isDumpOf(databaseName, key)) {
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

export async function databaseBackupsOf(
  userId: string,
  databaseId: string,
): Promise<DatabaseBackups> {
  const row = await findDatabase(userId, databaseId, "read");
  const canEdit = await canEditDatabase(userId, row);
  const plan = isFreeServer(row.serverId) ? "free" : "paid";
  if (plan === "free" || !backupStore()) {
    return { configured: false, plan, backups: [], restores: [], canEdit };
  }
  const [backups, restores] = await Promise.all([
    listDumps(row.databaseName),
    prisma.projectDatabaseRestore.findMany({
      where: {
        sourceDatabaseId: row.id,
        // Only nightly backups, not tables copied to Development.
        sourceKey: { startsWith: `${row.databaseName}/` },
      },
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
    plan,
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
  // A restore lands on the same server as the database it came from.
  const server = serverById(row.serverId);
  if (!at || !jobsConfigured(server)) {
    throw new ConfigurationError("Restores aren't set up here");
  }
  const subject = billingSubjectOf(row);
  await assertDatabaseAddOn(subject);
  await assertDatabaseAllowed(subject, "paid");

  // The copy lands beside the original: in its project, or on its account.
  const scope = row.projectId
    ? { projectId: row.projectId }
    : { ownerId: row.ownerId, projectId: null };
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
    const taskArn = await startDatabaseJob(server, "restore", {
      SOURCE_KEY: key,
      TARGET_DATABASE: login.databaseName,
    });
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
