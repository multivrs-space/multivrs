import "server-only";
import { RunTaskCommand } from "@aws-sdk/client-ecs";
import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { ConfigurationError } from "@multivrs/error-utils";
import { backupStore, databaseJobs } from "@/lib/databases/aws";
import type { DatabaseServer } from "@/lib/databases/servers";

/** Where paused databases' data is kept, apart from the dumps that expire. */
const PAUSED = "paused/";

/** Nightly dumps are `<database>/<stamp>.dump`; a paused one's is under `paused/`. */
const DUMP_KEY =
  /^(?:paused\/)?(db_[0-9a-f]{12})\/(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.dump$/;

export function dumpTime(key: string): Date | null {
  const match = DUMP_KEY.exec(key);
  if (!match) return null;
  const [, , year, month, day, hour, minute, second] = match;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

/** Whether the key names one of this database's nightly dumps. */
export function isDumpOf(databaseName: string, key: string): boolean {
  return !key.startsWith(PAUSED) && DUMP_KEY.exec(key)?.[1] === databaseName;
}

/** Whether the key names a paused database's data, not a nightly dump. */
export function isArchiveKey(key: string): boolean {
  return key.startsWith(PAUSED);
}

export function newArchiveKey(databaseName: string, at = new Date()): string {
  const stamp = at.toISOString().slice(0, 19).replace(/:/g, "");
  return `${PAUSED}${databaseName}/${stamp}Z.dump`;
}

/** Whether a dump has been stored. A dump only appears once it's complete. */
export async function dumpExists(key: string): Promise<boolean> {
  const store = backupStore();
  if (!store) return false;
  try {
    const { ContentLength } = await store.client.send(
      new HeadObjectCommand({ Bucket: store.bucket, Key: key }),
    );
    return (ContentLength ?? 0) > 0;
  } catch (error) {
    if ((error as { name?: string }).name === "NotFound") return false;
    throw error;
  }
}

/** Remove what was kept for a paused database, once it's running or deleted. */
export async function deleteArchives(databaseName: string) {
  const store = backupStore();
  if (!store) return;
  const { Contents } = await store.client.send(
    new ListObjectsV2Command({
      Bucket: store.bucket,
      Prefix: `${PAUSED}${databaseName}/`,
    }),
  );
  const keys = (Contents ?? []).flatMap(({ Key }) => (Key ? [{ Key }] : []));
  if (!keys.length) return;
  await store.client.send(
    new DeleteObjectsCommand({
      Bucket: store.bucket,
      Delete: { Objects: keys, Quiet: true },
    }),
  );
}

/** Whether this server's databases can be dumped and loaded by a job. */
export function jobsConfigured(server: DatabaseServer): boolean {
  return Boolean(
    databaseJobs() && backupStore() && server.backupTaskDefinition,
  );
}

/** Start a one-off job against a server; resolves to the task that runs it. */
export async function startDatabaseJob(
  server: DatabaseServer,
  command: "restore" | "archive" | "copy-tables",
  environment: Record<string, string>,
): Promise<string> {
  const jobs = databaseJobs();
  if (!jobs || !server.backupTaskDefinition) {
    throw new ConfigurationError("Database jobs aren't set up here");
  }
  const started = await jobs.client.send(
    new RunTaskCommand({
      cluster: jobs.cluster,
      taskDefinition: server.backupTaskDefinition,
      launchType: "FARGATE",
      count: 1,
      startedBy: `dashboard-${command}`,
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
            command: [command],
            environment: Object.entries(environment).map(([name, value]) => ({
              name,
              value,
            })),
          },
        ],
      },
    }),
  );
  const taskArn = started.tasks?.[0]?.taskArn;
  if (!taskArn)
    throw new Error(started.failures?.[0]?.reason ?? "No job started");
  return taskArn;
}
