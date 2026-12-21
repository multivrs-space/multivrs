export type DatabaseEnvironment = "production" | "development";

/** Free databases, or those that come with the Database add-on. */
export type DatabasePlan = "free" | "paid";

/** How long a free database may go unused before it's paused. */
export const DATABASE_IDLE_DAYS = 7;

/** A database in the dashboard's list. */
export interface DashboardDatabase {
  id: string;
  name: string;
  environment: DatabaseEnvironment;
  /** The same database's other environment, if it has one. */
  siblingId: string | null;
  plan: DatabasePlan;
  /** "moving" is on its way from the free server to a paid one. */
  status: "ready" | "restoring" | "error" | "paused" | "moving";
  /** The environment variable its connection string was saved as. */
  environmentKey: string | null;
  createdAt: string;
  /** The project it is attached to; null when it belongs to the account. */
  project: { id: string; name: string; slug: string } | null;
  /** Where it lives, e.g. "Washington, D.C., USA". */
  location: string;
  /** Postgres major version, e.g. "17". */
  postgresVersion: string;
}

/** The overview: where to connect, and how big it is. */
export interface DatabaseDetail extends DashboardDatabase {
  connection: {
    host: string;
    port: number;
    database: string;
    user: string;
    /** The full string with its password; only for people who can edit. */
    url: string | null;
  };
  /** Null when the server couldn't be reached just now. */
  stats: { bytes: number; tables: number; version: string } | null;
  storage: DatabaseStorage;
  canEdit: boolean;
  /** The account has the add-on, so a free database can be moved to it. */
  canMove: boolean;
  /** Production's tables can be copied when Development is added. */
  canCopyTables: boolean;
}

/** What an account's databases use of its plan. */
export interface AccountDatabaseUsage {
  plan: DatabasePlan;
  /** Databases on that plan, not counting Development sides. */
  databases: number;
  /** Null for any number. */
  includedDatabases: number | null;
  /** More databases and storage are billed instead of refused. */
  paysForExtra: boolean;
}

/** Space used against the limit one database is held to. */
export interface DatabaseStorage {
  /** Live when the server answered, else the last hourly measurement. */
  usedBytes: number | null;
  /** Used by Production and Development together. */
  sharedBytes: number;
  /** Null when the plan sets no limit. */
  limitBytes: number | null;
  /** Storage past the limit is billed instead of refused. */
  paysForExtra: boolean;
  /**
   * Why writes are refused: past its storage limit, the add-on is off, or
   * it's one database more than the account pays for.
   */
  readOnlyReason: "storage" | "add_on" | "databases" | null;
}

export interface DatabaseColumn {
  name: string;
  type: string;
}

export type DatabaseCell = string | number | boolean | null;

export interface DatabaseQueryResult {
  columns: DatabaseColumn[];
  rows: DatabaseCell[][];
  /** Rows returned or changed by the statement shown. */
  rowCount: number;
  /** e.g. SELECT, INSERT, CREATE. */
  command: string;
  /** More rows came back than the grid shows. */
  truncated: boolean;
  durationMs: number;
  /** How many statements ran. */
  statements: number;
}

export interface DatabaseTable {
  schema: string;
  name: string;
  kind: "table" | "view";
  /** Postgres's estimate; null before it has looked at the table. */
  rowEstimate: number | null;
  bytes: number;
}

export interface DatabaseTableColumn extends DatabaseColumn {
  nullable: boolean;
  primary: boolean;
  /** Its default, as Postgres writes it, e.g. now(). */
  default: string | null;
  /** An identity or generated column: Postgres fills it in. */
  generated: boolean;
  /** The column a foreign key points at. */
  references: { schema: string; table: string; column: string } | null;
  /** The allowed values, for an enum type. */
  enumValues: string[] | null;
}

export type DatabaseFilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "is_null"
  | "not_null";

export interface DatabaseFilter {
  column: string;
  operator: DatabaseFilterOperator;
  value?: string;
}

export interface DatabaseSort {
  column: string;
  direction: "asc" | "desc";
}

export interface DatabaseTableRows {
  columns: DatabaseTableColumn[];
  rows: DatabaseCell[][];
  hasMore: boolean;
  offset: number;
  /** Rows matching the filters. */
  total: number;
  kind: "table" | "view";
  /** A table with a primary key: rows can be changed one by one. */
  editable: boolean;
}

/** A row's primary key, column by column. */
export type DatabaseRowKey = Record<string, DatabaseCell>;

/** Values to write, as text Postgres reads into each column's type; null is NULL. */
export type DatabaseRowValues = Record<string, string | null>;

export const DATABASE_COLUMN_TYPES = [
  "identity",
  "uuid",
  "text",
  "varchar",
  "int4",
  "int8",
  "numeric",
  "float8",
  "bool",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "json",
  "jsonb",
  "bytea",
] as const;
export type DatabaseColumnType = (typeof DATABASE_COLUMN_TYPES)[number];

/** Defaults offered by name; anything else is stored as a plain value. */
export const DATABASE_DEFAULT_EXPRESSIONS = [
  "now()",
  "gen_random_uuid()",
  "true",
  "false",
] as const;

export interface DatabaseNewColumn {
  name: string;
  type: DatabaseColumnType;
  nullable: boolean;
  primary: boolean;
  unique: boolean;
  /** One of DATABASE_DEFAULT_EXPRESSIONS, a plain value, or none. */
  default: string | null;
}

/** A query saved from the SQL editor, or one kept in history. */
export interface DatabaseSavedQuery {
  id: string;
  name: string | null;
  sql: string;
  succeeded: boolean | null;
  durationMs: number | null;
  updatedAt: string;
}

/** Tables and their columns, for the SQL editor's suggestions. */
export type DatabaseSchemaOutline = {
  schema: string;
  table: string;
  columns: string[];
}[];

export type DatabaseMetricsRange = "24h" | "7d";

/** One hour of a database's activity. */
export interface DatabaseMetricsPoint {
  at: string;
  sizeBytes: number;
  connections: number;
  commits: number;
  rollbacks: number;
  rowsRead: number;
  rowsWritten: number;
  deadlocks: number;
  /** Share of reads served from memory; null in an hour with no reads. */
  cacheHitRatio: number | null;
}

export interface DatabaseStatement {
  id: string;
  /** Normalized: literal values are shown as $1, $2, … */
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  rows: number;
  cacheHitRatio: number | null;
}

export interface DatabaseMetrics {
  range: DatabaseMetricsRange;
  points: DatabaseMetricsPoint[];
  /** Null when the server couldn't be reached just now. */
  connections: {
    active: number;
    idle: number;
    idleInTransaction: number;
    total: number;
    limit: number;
  } | null;
  /** Null when the viewer can't edit, or the server doesn't track them. */
  statements: DatabaseStatement[] | null;
  storage: DatabaseStorage;
}

export type DatabaseLogRange = "1h" | "24h" | "7d";

export interface DatabaseLogLine {
  id: string;
  at: string;
  /** LOG, ERROR, WARNING, FATAL, … */
  level: string;
  message: string;
}

export interface DatabaseLogs {
  configured: boolean;
  range: DatabaseLogRange;
  /** Newest first. */
  lines: DatabaseLogLine[];
  /** More lines matched than are shown. */
  truncated: boolean;
}

export interface DatabaseBackup {
  key: string;
  at: string;
  sizeBytes: number;
}

export interface DatabaseRestore {
  id: string;
  status: "running" | "succeeded" | "failed";
  backupAt: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** The new database the dump was loaded into, while it exists. */
  target: { id: string; name: string } | null;
}

export interface DatabaseBackups {
  configured: boolean;
  /** Free databases aren't backed up. */
  plan: DatabasePlan;
  /** Newest first. */
  backups: DatabaseBackup[];
  restores: DatabaseRestore[];
  canEdit: boolean;
}
