import "server-only";
import { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { ECSClient } from "@aws-sdk/client-ecs";
import { S3Client } from "@aws-sdk/client-s3";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

/**
 * The account the database servers run in, which is not the account email
 * runs in, so it has its own region and key. Each part (backups, jobs, logs)
 * works once its own variables are set.
 */

function credentials() {
  const accessKeyId = process.env.DATABASES_AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.DATABASES_AWS_SECRET_ACCESS_KEY;
  const region = process.env.DATABASES_AWS_REGION;
  if (!accessKeyId || !secretAccessKey || !region) return null;
  return { region, credentials: { accessKeyId, secretAccessKey } };
}

let s3: S3Client | undefined;
let ecs: ECSClient | undefined;
let logs: CloudWatchLogsClient | undefined;
let secrets: SecretsManagerClient | undefined;

/** Where nightly dumps are kept, or null if backups aren't set up here. */
export function backupStore() {
  const config = credentials();
  const bucket = process.env.DATABASES_BACKUP_BUCKET;
  if (!config || !bucket) return null;
  s3 ??= new S3Client(config);
  return { client: s3, bucket };
}

/**
 * Where one-off jobs run, or null if jobs aren't set up here. Which task
 * runs comes from the database's server.
 */
export function databaseJobs() {
  const config = credentials();
  const cluster = process.env.DATABASES_JOBS_CLUSTER;
  const subnets =
    process.env.DATABASES_JOBS_SUBNETS?.split(",").filter(Boolean);
  const securityGroup = process.env.DATABASES_JOBS_SECURITY_GROUP;
  if (!config || !cluster || !subnets?.length || !securityGroup) return null;
  ecs ??= new ECSClient(config);
  return { client: ecs, cluster, subnets, securityGroup };
}

/** Reads a server's logs, or null if they aren't readable here. */
export function databaseLogStore(logGroupName: string | null) {
  const config = credentials();
  if (!config || !logGroupName) return null;
  logs ??= new CloudWatchLogsClient(config);
  return { client: logs, logGroupName };
}

/** Reads a server's admin password, or null without AWS credentials. */
export function adminSecretStore(secretId: string) {
  const config = credentials();
  if (!config) return null;
  secrets ??= new SecretsManagerClient(config);
  return { client: secrets, secretId };
}
