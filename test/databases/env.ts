/**
 * Shared setup for the database gate tests. They run only from
 * scripts/test-databases.sh, which starts throwaway Postgres servers in
 * Docker; anywhere else they skip, and they refuse an app database that isn't
 * on this machine, so they can never touch a real one.
 */
import { createRequire } from "node:module";

/** The parts of pg's client these tests use. */
interface Client {
  connect(): Promise<void>;
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
  end(): Promise<void>;
}

// The driver the web app itself uses; the tests folder doesn't install its own.
const { Client } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("pg") as {
  Client: new (config: Record<string, unknown>) => Client;
};

export const enabled = process.env.DATABASES_TEST === "1";

if (enabled) {
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    const host = new URL(process.env[name] ?? "postgresql://unset").hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      throw new Error(`${name} must point at this machine for these tests`);
    }
  }
}

const password = process.env.DATABASES_TEST_PASSWORD ?? "";

/** A customer-database server as the app describes one. */
export interface TestServer {
  id: string;
  plan: "paid";
  location: string;
  version: string;
  host: string;
  adminHost: string;
  port: number;
  adminUser: string;
  adminSecretArn: null;
  adminPassword: string;
  ssl: boolean;
  logGroup: null;
  backupTaskDefinition: null;
}

function server(version: "17" | "18"): TestServer {
  return {
    // Matches what DATABASES_ADMIN_URL gives the app for the pg18 server.
    id: `local-pg${version}`,
    plan: "paid",
    location: "local",
    version,
    host: "127.0.0.1",
    adminHost: "127.0.0.1",
    port: Number(process.env[`DATABASES_TEST_PG${version}_PORT`] ?? 0),
    adminUser: "postgres",
    adminSecretArn: null,
    adminPassword: password,
    ssl: false,
    logGroup: null,
    backupTaskDefinition: null,
  };
}

export const servers = [server("17"), server("18")];

/** Run SQL as the server's admin, for setting up and checking. */
export async function asAdmin<T>(
  target: TestServer,
  run: (client: Client) => Promise<T>,
  database = "postgres",
): Promise<T> {
  const client = new Client({
    host: target.adminHost,
    port: target.port,
    user: target.adminUser,
    password: target.adminPassword,
    database,
  });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The Postgres error code a promise rejects with. */
export async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return String((error as { code?: unknown }).code ?? (error as Error).name);
  }
  throw new Error("expected it to fail");
}
