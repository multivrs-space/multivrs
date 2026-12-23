import "server-only";
import { randomBytes } from "node:crypto";
import { GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { ConfigurationError, ValidationError } from "@multivrs/error-utils";
import { Client, type FieldDef } from "pg";
import type {
  DatabaseColumn,
  DatabaseQueryResult,
  DatabaseTable,
} from "@/features/dashboard/types/database.types";
import { adminSecretStore } from "@/lib/databases/aws";
import type { DatabaseServer } from "@/lib/databases/servers";
import { derivedSecret } from "@/lib/services/environment-crypto.service";

export { databaseServerConfigured } from "@/lib/databases/servers";

/**
 * The Postgres servers customer databases live on. Each database gets its
 * own login that owns it and can connect to nothing else, so a project's code
 * and the dashboard's table browser and SQL editor (which connect as that
 * login, never as the admin) only ever reach that one database.
 */

/** A database's name and login, and the server it lives on. */
export interface DatabaseLogin {
  databaseName: string;
  roleName: string;
  password: string;
  server: DatabaseServer;
}

/** What a dashboard query can return before the rest is left out. */
const MAX_ROWS = 500;
/** How long one statement may run, so a slow query can't hold a connection. */
const STATEMENT_TIMEOUT_MS = 15_000;
/** Connections one database's login may hold open at once. */
const CONNECTION_LIMIT = { free: 10, paid: 20 };

const IDENTIFIER = /^[a-z][a-z0-9_]{2,62}$/;
const PASSWORD = /^[A-Za-z0-9]{32,}$/;

/** How long a password read from the secret store is reused. */
const ADMIN_PASSWORD_TTL_MS = 5 * 60_000;

/** Admin passwords read from the secret store, by server. */
const cachedPasswords = new Map<string, { value: string; until: number }>();

async function adminPassword(
  server: DatabaseServer,
  fresh: boolean,
): Promise<string> {
  if (server.adminPassword !== null) return server.adminPassword;
  const cached = cachedPasswords.get(server.id);
  if (!fresh && cached && cached.until > Date.now()) return cached.value;
  const store = server.adminSecretArn
    ? adminSecretStore(server.adminSecretArn)
    : null;
  if (!store) {
    throw new ConfigurationError("Databases aren't set up in this environment");
  }
  const { SecretString } = await store.client.send(
    new GetSecretValueCommand({ SecretId: store.secretId }),
  );
  const password = SecretString
    ? (JSON.parse(SecretString) as { password?: unknown }).password
    : undefined;
  if (typeof password !== "string" || !password) {
    throw new ConfigurationError("Databases aren't set up in this environment");
  }
  cachedPasswords.set(server.id, {
    value: password,
    until: Date.now() + ADMIN_PASSWORD_TTL_MS,
  });
  return password;
}

function isWrongPassword(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "28P01";
}

/** A fresh name and login for a new database. Names never repeat. */
export function newDatabaseLogin(server: DatabaseServer): DatabaseLogin {
  const id = randomBytes(6).toString("hex");
  return {
    databaseName: `db_${id}`,
    roleName: `db_${id}`,
    // Letters and digits only, so it can sit in a URL and in SQL as is.
    password: randomBytes(24).toString("base64url").replace(/[-_]/g, "0"),
    server,
  };
}

function assertSafe(login: DatabaseLogin) {
  if (
    !IDENTIFIER.test(login.databaseName) ||
    !IDENTIFIER.test(login.roleName) ||
    !PASSWORD.test(login.password)
  ) {
    throw new ValidationError("Not a database this server made");
  }
}

function sslFor(server: DatabaseServer) {
  return server.ssl ? { rejectUnauthorized: false } : false;
}

async function connectAdmin(
  server: DatabaseServer,
  fresh: boolean,
  database = "postgres",
): Promise<Client> {
  const client = new Client({
    host: server.adminHost,
    port: server.port,
    database,
    user: server.adminUser,
    password: await adminPassword(server, fresh),
    ssl: sslFor(server),
    connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

async function withAdmin<T>(
  server: DatabaseServer,
  run: (client: Client) => Promise<T>,
  database?: string,
): Promise<T> {
  // A refused password usually means AWS has just changed it: read it again.
  const client = await connectAdmin(server, false, database).catch(
    (error: unknown) => {
      if (!isWrongPassword(error)) throw error;
      cachedPasswords.delete(server.id);
      return connectAdmin(server, true, database);
    },
  );
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Postgres lets every login connect to its built-in databases. Close them,
 * so a customer's login can open its own database and nothing else. Repeating
 * it is harmless; where the admin doesn't own one (RDS's template1), Postgres
 * only warns.
 */
async function closeBuiltInDatabases(client: Client) {
  const { rows } = await client.query<{ name: string }>(
    `SELECT datname AS name FROM pg_database
      WHERE datname IN ('postgres', 'template1', current_database())`,
  );
  for (const { name } of rows) {
    await client
      .query(
        `REVOKE CONNECT ON DATABASE ${client.escapeIdentifier(name)} FROM PUBLIC`,
      )
      .catch(() => undefined);
  }
}

/** Create the login, then the database it owns, closed to every other login. */
export async function createServerDatabase(login: DatabaseLogin) {
  assertSafe(login);
  const role = `"${login.roleName}"`;
  const database = `"${login.databaseName}"`;
  await withAdmin(login.server, async (client) => {
    await closeBuiltInDatabases(client);
    await client.query(
      `CREATE ROLE ${role} WITH LOGIN PASSWORD '${login.password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT ${CONNECTION_LIMIT[login.server.plan]}`,
    );
    try {
      // Managed servers (RDS) need the admin to be a member of a role before
      // it can create a database that role owns.
      await client.query(`GRANT ${role} TO CURRENT_USER`);
      // CREATE DATABASE can't run in a transaction, so each step is its own.
      await client.query(`CREATE DATABASE ${database} OWNER ${role}`);
      await client.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
      await addSearch(login);
    } catch (error) {
      await client
        .query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
        .catch(() => undefined);
      await client.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
      throw error;
    }
  });
}

/** What search by meaning (vectors) and by misspelled words needs. */
const SEARCH_EXTENSIONS = ["vector", "pg_trgm"];

/**
 * Add what search needs, which a customer's own login may not. It sits in a
 * schema of its own that plain SQL looks in too, so `vector(1536)` just works
 * in their tables. Safe to repeat; a server without one goes without it.
 */
async function addSearch(login: DatabaseLogin) {
  await withAdmin(
    login.server,
    async (client) => {
      const { rows } = await client.query<{ name: string }>(
        `SELECT name FROM pg_available_extensions
          WHERE name = ANY($1) AND installed_version IS NULL`,
        [SEARCH_EXTENSIONS],
      );
      if (!rows.length) return;
      await client.query("CREATE SCHEMA IF NOT EXISTS extensions");
      await client.query("GRANT USAGE ON SCHEMA extensions TO PUBLIC");
      for (const { name } of rows) {
        await client.query(
          `CREATE EXTENSION IF NOT EXISTS ${name} SCHEMA extensions`,
        );
      }
      await client.query(
        `ALTER DATABASE "${login.databaseName}" SET search_path = "$user", public, extensions`,
      );
    },
    login.databaseName,
  );
}

/**
 * Pages can watch every table that's open, however it was opened: here, in a
 * migration or with a tool of the customer's own. Postgres logs each changed
 * row whole, so the service can tell whom a change matters to. It refuses
 * every change to a followed table when it can't log what it was told to, as
 * with columns worked out on reading, so those log their key alone.
 *
 * It's the admin's, in the admin's schema, as the admin's own changes run it.
 */
const KEEP_LIVE = `
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE OR REPLACE FUNCTION extensions.keep_live() RETURNS event_trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $keep$
DECLARE one record; wanted "char";
BEGIN
  IF current_setting('multivrs.keeping_live', true) = 'yes' THEN RETURN; END IF;
  PERFORM set_config('multivrs.keeping_live', 'yes', true);
  FOR one IN
    SELECT c.oid::regclass AS name, c.relreplident AS logs, p.followed,
           EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid = c.oid
                      AND a.attgenerated = 'v' AND NOT a.attisdropped) AS reckoned,
           EXISTS (SELECT FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary) AS keyed
      FROM pg_class c
     CROSS JOIN LATERAL (SELECT EXISTS (
            SELECT FROM pg_publication_rel r JOIN pg_publication p ON p.oid = r.prpubid
             WHERE p.pubname = 'multivrs_live' AND r.prrelid = c.oid) AS followed) p
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
       AND c.relpersistence = 'p' AND (c.relrowsecurity OR p.followed)
  LOOP
    IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname = 'multivrs_live') THEN
      CREATE PUBLICATION multivrs_live;
    END IF;
    IF EXISTS (SELECT FROM pg_publication p WHERE p.pubname = 'multivrs_live'
                  AND to_jsonb(p) ->> 'pubgencols' = 'n') THEN
      ALTER PUBLICATION multivrs_live SET (publish_generated_columns = stored);
    END IF;
    IF one.reckoned AND NOT one.keyed THEN
      IF one.followed THEN
        EXECUTE format('ALTER PUBLICATION multivrs_live DROP TABLE %s', one.name);
      END IF;
      CONTINUE;
    END IF;
    wanted := CASE WHEN one.reckoned THEN 'd' ELSE 'f' END;
    IF one.logs <> wanted THEN
      EXECUTE format('ALTER TABLE %s REPLICA IDENTITY %s', one.name,
                     CASE wanted WHEN 'f' THEN 'FULL' ELSE 'DEFAULT' END);
    END IF;
    IF NOT one.followed THEN
      EXECUTE format('ALTER PUBLICATION multivrs_live ADD TABLE %s', one.name);
    END IF;
  END LOOP;
  PERFORM set_config('multivrs.keeping_live', '', true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Live updates were not set up: %', SQLERRM;
END $keep$;
DROP EVENT TRIGGER IF EXISTS multivrs_keep_live;
CREATE EVENT TRIGGER multivrs_keep_live ON ddl_command_end
  WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE', 'ALTER PUBLICATION')
  EXECUTE FUNCTION extensions.keep_live();`;

export async function keepTablesLive(login: DatabaseLogin) {
  assertSafe(login);
  await withAdmin(
    login.server,
    (client) => client.query(KEEP_LIVE),
    login.databaseName,
  );
}

/** Remove the database and its login. Safe to repeat. */
export async function dropServerDatabase(login: DatabaseLogin) {
  assertSafe(login);
  await withAdmin(login.server, async (client) => {
    await stopLive(client, login);
    await client.query(
      `DROP DATABASE IF EXISTS "${login.databaseName}" WITH (FORCE)`,
    );
    await client.query(
      `DROP ROLE IF EXISTS "${login.roleName}", "${apiRoleOf(login)}", "${liveUserOf(login.roleName)}"`,
    );
  });
}

/**
 * Follows the database's changes for live updates. It may read the server's
 * change log, which the customer's own login may not, so its password isn't
 * one they could know or work out.
 */
export function liveLoginOf({ roleName }: Pick<DatabaseLogin, "roleName">) {
  return {
    user: liveUserOf(roleName),
    password: derivedSecret(`database-live:${roleName}`),
  };
}

const liveUserOf = (roleName: string) => `${roleName}_live`;

async function roleExists(client: Client, role: string): Promise<boolean> {
  const { rowCount } = await client.query(
    "SELECT FROM pg_roles WHERE rolname = $1",
    [role],
  );
  return Boolean(rowCount);
}

/** Make the login live updates use. Safe to repeat. */
export async function createLiveLogin(login: DatabaseLogin) {
  assertSafe(login);
  const { password, user } = liveLoginOf(login);
  await withAdmin(login.server, async (client) => {
    const managed = await roleExists(client, "rds_replication");
    if (!(await roleExists(client, user))) {
      await client.query(
        `CREATE ROLE "${user}" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5`,
      );
    }
    await client.query(
      `ALTER ROLE "${user}" WITH LOGIN PASSWORD '${password}'${managed ? "" : " REPLICATION"}`,
    );
    // Managed servers hand the right out through a role of their own.
    if (managed) await client.query(`GRANT rds_replication TO "${user}"`);
    await client.query(
      `GRANT CONNECT ON DATABASE "${login.databaseName}" TO "${user}"`,
    );
  });
  // Those made before there was search.
  await addSearch(login);
}

/** Postgres won't drop a database while its changes are being followed. */
async function stopLive(client: Client, login: DatabaseLogin) {
  const user = liveUserOf(login.roleName);
  if (!(await roleExists(client, user))) return;
  await client.query(`ALTER ROLE "${user}" NOLOGIN`);
  for (let tries = 0; tries < 50; tries += 1) {
    const { rowCount } = await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = $1 AND usename = $2`,
      [login.databaseName, user],
    );
    if (!rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** What the automatic API's requests run as; nobody signs in as it. */
export function apiRoleOf(login: Pick<DatabaseLogin, "roleName">): string {
  return `${login.roleName}_api`;
}

/**
 * Make the API's role, which owns nothing, and let the database's own login
 * turn into it (but not have its rights all along). Safe to repeat.
 */
export async function createApiRole(login: DatabaseLogin) {
  assertSafe(login);
  const role = apiRoleOf(login);
  await withAdmin(login.server, async (client) => {
    if (!(await roleExists(client, role))) {
      await client.query(
        `CREATE ROLE "${role}" NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`,
      );
    }
    await client.query(
      `GRANT "${role}" TO "${login.roleName}" WITH INHERIT FALSE, SET TRUE`,
    );
  });
}

/** The connection string a project's code uses for this database. */
export function connectionString(login: DatabaseLogin): string {
  const { host, port, ssl } = login.server;
  return `postgresql://${login.roleName}:${login.password}@${host}:${port}/${login.databaseName}?sslmode=${ssl ? "require" : "disable"}`;
}

/** Host, port and database, without the password, for display. */
export function connectionParts(login: DatabaseLogin) {
  return {
    host: login.server.host,
    port: login.server.port,
    database: login.databaseName,
    user: login.roleName,
  };
}

/** Connect as the database's own login, never the admin. */
export async function withDatabase<T>(
  login: DatabaseLogin,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  assertSafe(login);
  const client = new Client({
    host: login.server.adminHost,
    port: login.server.port,
    database: login.databaseName,
    user: login.roleName,
    password: login.password,
    ssl: sslFor(login.server),
    connectionTimeoutMillis: 10_000,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    application_name: "multivrs-dashboard",
  });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Postgres type ids the results grid names; the rest show as "value". */
const TYPE_NAMES: Record<number, string> = {
  16: "bool",
  17: "bytea",
  20: "int8",
  21: "int2",
  23: "int4",
  25: "text",
  114: "json",
  700: "float4",
  701: "float8",
  1042: "char",
  1043: "varchar",
  1082: "date",
  1083: "time",
  1114: "timestamp",
  1184: "timestamptz",
  1700: "numeric",
  2950: "uuid",
  3802: "jsonb",
};

function columnsOf(fields: FieldDef[]): DatabaseColumn[] {
  return fields.map((field) => ({
    name: field.name,
    type: TYPE_NAMES[field.dataTypeID] ?? "value",
  }));
}

/** A value the browser can show: text for anything that isn't plain JSON. */
export function cell(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  }
  if (Buffer.isBuffer(value)) return `\\x${value.toString("hex")}`;
  if (typeof value === "bigint") return value.toString();
  return JSON.stringify(value);
}

type ArrayResult = {
  command: string;
  rowCount: number | null;
  fields: FieldDef[];
  rows: unknown[][];
};

/**
 * Run SQL as the database's login. Several statements run in order; the
 * grid shows the last one that returned rows, or else the last one.
 */
export async function runDatabaseQuery(
  login: DatabaseLogin,
  sql: string,
): Promise<DatabaseQueryResult> {
  const started = performance.now();
  const raw = await withDatabase(login, (client) =>
    client.query({ text: sql, rowMode: "array" }),
  );
  const durationMs = Math.round(performance.now() - started);
  const results = (Array.isArray(raw) ? raw : [raw]) as ArrayResult[];
  const shown =
    [...results].reverse().find((result) => result.fields?.length) ??
    results.at(-1);
  if (!shown) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      command: "",
      truncated: false,
      durationMs,
      statements: 0,
    };
  }
  return {
    columns: columnsOf(shown.fields ?? []),
    rows: (shown.rows ?? []).slice(0, MAX_ROWS).map((row) => row.map(cell)),
    rowCount: shown.rowCount ?? shown.rows?.length ?? 0,
    command: shown.command ?? "",
    truncated: (shown.rows?.length ?? 0) > MAX_ROWS,
    durationMs,
    statements: results.length,
  };
}

/** Tables, views and their rough sizes, outside Postgres's own schemas. */
export async function listDatabaseTables(
  login: DatabaseLogin,
): Promise<DatabaseTable[]> {
  const { rows } = await withDatabase(login, (client) =>
    client.query<{
      schema: string;
      name: string;
      kind: string;
      estimate: string;
      bytes: string;
    }>(
      `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
              c.reltuples::bigint AS estimate,
              pg_total_relation_size(c.oid) AS bytes
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', '_mv')
          AND n.nspname NOT LIKE 'pg_toast%'
          AND n.nspname NOT LIKE 'pg_temp%'
        ORDER BY n.nspname = 'public' DESC, n.nspname, c.relname`,
    ),
  );
  return rows.map((row) => ({
    schema: row.schema,
    name: row.name,
    kind: row.kind === "v" || row.kind === "m" ? "view" : "table",
    // -1 until Postgres has looked at the table once.
    rowEstimate: Number(row.estimate) >= 0 ? Number(row.estimate) : null,
    bytes: Number(row.bytes),
  }));
}

/** Size on disk and how many tables, for the overview. */
export async function databaseStats(login: DatabaseLogin) {
  const { rows } = await withDatabase(login, (client) =>
    client.query<{ bytes: string; tables: string; version: string }>(
      `SELECT pg_database_size(current_database()) AS bytes,
              (SELECT count(*) FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind IN ('r', 'p')
                  AND n.nspname NOT IN ('pg_catalog', 'information_schema', '_mv')
                  AND n.nspname NOT LIKE 'pg_toast%') AS tables,
              current_setting('server_version') AS version`,
    ),
  );
  const row = rows[0];
  return {
    bytes: Number(row?.bytes ?? 0),
    tables: Number(row?.tables ?? 0),
    version: (row?.version ?? "").split(" ")[0] ?? "",
  };
}

/** The admin's login name, so its own work can be left out of what customers see. */
export function adminRoleName(server: DatabaseServer): string {
  return server.adminUser;
}

function assertDatabaseName(name: string) {
  if (!IDENTIFIER.test(name)) {
    throw new ValidationError("Not a database this server made");
  }
}

/** One database's size and Postgres's running totals for it. */
export interface ServerDatabaseUsage {
  databaseName: string;
  sizeBytes: bigint;
  connections: number;
  commits: bigint;
  rollbacks: bigint;
  rowsRead: bigint;
  rowsInserted: bigint;
  rowsUpdated: bigint;
  rowsDeleted: bigint;
  blocksHit: bigint;
  blocksRead: bigint;
  deadlocks: bigint;
  /**
   * Grows with every client that connects and every query it runs. Postgres's
   * own upkeep doesn't move it, and neither does measuring.
   */
  activity: bigint;
}

/** Every customer database on a server, measured in one query. */
export async function measureServerDatabases(
  server: DatabaseServer,
): Promise<ServerDatabaseUsage[]> {
  const { rows } = await withAdmin(server, (client) =>
    client.query<Record<string, string>>(
      `SELECT d.datname AS name,
              pg_database_size(d.oid)::text AS size,
              s.numbackends::text AS connections,
              s.xact_commit::text AS commits,
              s.xact_rollback::text AS rollbacks,
              s.tup_returned::text AS read,
              s.tup_inserted::text AS inserted,
              s.tup_updated::text AS updated,
              s.tup_deleted::text AS deleted,
              s.blks_hit::text AS hit,
              s.blks_read::text AS blocks_read,
              s.deadlocks::text AS deadlocks,
              (s.sessions + ceil(s.active_time)::bigint)::text AS activity
         FROM pg_database d
         JOIN pg_stat_database s ON s.datid = d.oid
        WHERE d.datname ~ '^db_[0-9a-f]{12}$'`,
    ),
  );
  return rows.map((row) => ({
    databaseName: row.name ?? "",
    sizeBytes: BigInt(row.size ?? 0),
    connections: Number(row.connections ?? 0),
    commits: BigInt(row.commits ?? 0),
    rollbacks: BigInt(row.rollbacks ?? 0),
    rowsRead: BigInt(row.read ?? 0),
    rowsInserted: BigInt(row.inserted ?? 0),
    rowsUpdated: BigInt(row.updated ?? 0),
    rowsDeleted: BigInt(row.deleted ?? 0),
    blocksHit: BigInt(row.hit ?? 0),
    blocksRead: BigInt(row.blocks_read ?? 0),
    deadlocks: BigInt(row.deadlocks ?? 0),
    activity: BigInt(row.activity ?? 0),
  }));
}

/**
 * Make new transactions in the database read-only, or writable again. Open
 * connections are closed so they reconnect under the new setting.
 */
export async function setServerDatabaseReadOnly(
  server: DatabaseServer,
  databaseName: string,
  readOnly: boolean,
) {
  assertDatabaseName(databaseName);
  const database = `"${databaseName}"`;
  await withAdmin(server, async (client) => {
    await client.query(
      readOnly
        ? `ALTER DATABASE ${database} SET default_transaction_read_only = on`
        : `ALTER DATABASE ${database} RESET default_transaction_read_only`,
    );
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [databaseName],
    );
  });
}

/**
 * Turn a database's login off, closing what it has open, or on again. The
 * data stays where it is, and only the admin can reach it meanwhile.
 */
export async function setServerDatabaseLogin(
  server: DatabaseServer,
  databaseName: string,
  enabled: boolean,
) {
  assertDatabaseName(databaseName);
  const live = liveUserOf(databaseName);
  await withAdmin(server, async (client) => {
    for (const role of [databaseName, live]) {
      if (role === live && !(await roleExists(client, live))) continue;
      await client.query(
        `ALTER ROLE "${role}" ${enabled ? "LOGIN" : "NOLOGIN"}`,
      );
    }
    if (enabled) return;
    await client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [databaseName],
    );
  });
}

/** Connections open to the database right now, by what they're doing. */
export async function databaseConnections(
  server: DatabaseServer,
  databaseName: string,
) {
  assertDatabaseName(databaseName);
  const { rows } = await withAdmin(server, (client) =>
    client.query<{ state: string | null; count: string }>(
      `SELECT state, count(*)::text AS count FROM pg_stat_activity
        WHERE datname = $1 AND usename = $1
        GROUP BY state`,
      [databaseName],
    ),
  );
  const count = (state: string) =>
    Number(rows.find((row) => row.state === state)?.count ?? 0);
  return {
    active: count("active"),
    idle: count("idle"),
    idleInTransaction:
      count("idle in transaction") + count("idle in transaction (aborted)"),
    total: rows.reduce((sum, row) => sum + Number(row.count), 0),
    limit: CONNECTION_LIMIT[server.plan],
  };
}

/**
 * The statements that took the most time in this database, from its own
 * login only. Null where the server doesn't track statements.
 */
export async function topStatements(
  server: DatabaseServer,
  databaseName: string,
) {
  assertDatabaseName(databaseName);
  return withAdmin(server, async (client) => {
    await client
      .query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
      .catch(() => undefined);
    const result = await client
      .query<{
        id: string;
        query: string;
        calls: string;
        total_ms: number;
        mean_ms: number;
        rows: string;
        hit: string;
        read: string;
      }>(
        `SELECT s.queryid::text AS id, s.query, s.calls::text AS calls,
                s.total_exec_time AS total_ms, s.mean_exec_time AS mean_ms,
                s.rows::text AS rows, s.shared_blks_hit::text AS hit,
                s.shared_blks_read::text AS read
           FROM pg_stat_statements s
           JOIN pg_database d ON d.oid = s.dbid
           JOIN pg_roles r ON r.oid = s.userid
          WHERE d.datname = $1 AND r.rolname = $1
          ORDER BY s.total_exec_time DESC
          LIMIT 25`,
        [databaseName],
      )
      .catch(() => null);
    if (!result) return null;
    return result.rows.map((row) => {
      const hit = Number(row.hit);
      const read = Number(row.read);
      return {
        id: row.id,
        query: row.query,
        calls: Number(row.calls),
        totalMs: Math.round(row.total_ms),
        meanMs: Math.round(row.mean_ms * 100) / 100,
        rows: Number(row.rows),
        cacheHitRatio: hit + read > 0 ? hit / (hit + read) : null,
      };
    });
  });
}
