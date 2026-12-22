import { z } from "zod";
import { DATABASE_COLUMN_TYPES } from "@/features/dashboard/types/database.types";

export const createDatabaseSchema = z.object({
  /** The account (its URL slug) the database belongs to. */
  account: z.string().min(1).max(64),
  /** The project to attach it to; none keeps it on the account. */
  projectId: z.uuid().nullable().optional(),
  name: z
    .string()
    .trim()
    .min(1, "Give the database a name")
    .max(48)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, numbers and dashes"),
  /** Save the connection string to the project as this variable. */
  environmentKey: z
    .string()
    .max(128)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Letters, numbers and underscores")
    .nullable()
    .optional(),
  /** Make its Development side too. */
  development: z.boolean().default(false),
  /** A location code such as "iad1"; the default server's when left out. */
  location: z
    .string()
    .regex(/^[a-z0-9]{2,12}$/)
    .nullable()
    .optional(),
  /** A Postgres major version such as "17". */
  postgresVersion: z
    .string()
    .regex(/^\d{2}$/)
    .nullable()
    .optional(),
});

export const updateDatabaseSchema = z.object({
  /** They said yes to linking it to the rest of the project. */
  connect: z.boolean().default(false),
  projectId: z.uuid().nullable(),
});

export const addDevelopmentDatabaseSchema = z.object({
  /** Copy Production's tables, without their rows. */
  copyTables: z.boolean().default(false),
});

export const databaseQuerySchema = z.object({
  sql: z.string().trim().min(1, "Write a query to run").max(100_000),
});

export const databaseIdSchema = z.uuid();

export const databaseMetricsRangeSchema = z.enum(["24h", "7d"]).catch("24h");

export const databaseLogRangeSchema = z.enum(["1h", "24h", "7d"]).catch("1h");

export const databaseBackupSchema = z.object({
  key: z.string().min(1).max(200),
});

const cellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const identifierSchema = z.string().min(1).max(63);
const rowValuesSchema = z.record(
  identifierSchema,
  z.string().max(1_000_000).nullable(),
);
const rowKeySchema = z.record(identifierSchema, cellSchema);

export const databaseFiltersSchema = z
  .array(
    z.object({
      column: identifierSchema,
      operator: z.enum([
        "eq",
        "neq",
        "gt",
        "gte",
        "lt",
        "lte",
        "contains",
        "is_null",
        "not_null",
      ]),
      value: z.string().max(10_000).optional(),
    }),
  )
  .max(20);

export const databaseSortSchema = z
  .array(
    z.object({
      column: identifierSchema,
      direction: z.enum(["asc", "desc"]),
    }),
  )
  .max(5);

export const databaseRowInsertSchema = z.object({ values: rowValuesSchema });

export const databaseRowUpdateSchema = z.object({
  key: rowKeySchema,
  values: rowValuesSchema,
});

export const databaseRowDeleteSchema = z.object({
  keys: z.array(rowKeySchema).min(1).max(500),
});

export const databaseNewColumnSchema = z.object({
  name: identifierSchema,
  type: z.enum(DATABASE_COLUMN_TYPES),
  nullable: z.boolean(),
  primary: z.boolean(),
  unique: z.boolean(),
  default: z.string().max(1000).nullable(),
});

export const databaseCreateTableSchema = z.object({
  schema: identifierSchema.default("public"),
  name: identifierSchema,
  columns: z.array(databaseNewColumnSchema).min(1).max(100),
});

export const databaseSavedQuerySchema = z.object({
  id: z.uuid().nullable().optional(),
  name: z.string().trim().min(1, "Name the query").max(120),
  sql: z.string().min(1).max(100_000),
});
