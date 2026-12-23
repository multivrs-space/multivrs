import "server-only";
import { ValidationError } from "@multivrs/error-utils";
import {
  type Client,
  DatabaseError,
  escapeIdentifier,
  escapeLiteral,
} from "pg";
import type {
  ApiAction,
  ApiRule,
  ApiTable,
} from "@/features/dashboard/types/database-api.types";
import { API_ACTIONS } from "@/features/dashboard/types/database-api.types";
import {
  apiRoleOf,
  createApiRole,
  createLiveLogin,
  type DatabaseLogin,
  withDatabase,
} from "@/lib/databases/postgres-server";
import { storedRuleSchema } from "@/lib/schemas/database-api.schemas";

/**
 * The automatic API's side of a customer database. Rules are Postgres's own
 * row policies, so they hold whatever asks; we only write them, with a note
 * on each saying what was chosen. They name no login, so they also survive
 * being backed up and put back somewhere else.
 */

/** The tables whose changes the API service hears of. */
const LIVE_PUBLICATION = "multivrs_live";

/** SQL that makes the publication if it isn't there. */
export const MAKE_LIVE_PUBLICATION = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_publication WHERE pubname = '${LIVE_PUBLICATION}') THEN
    CREATE PUBLICATION ${LIVE_PUBLICATION};
  END IF;
END $$;`;

const policyName = (action: ApiAction) => `multivrs_api_${action}`;

const WHO_IS_ASKING = `
CREATE SCHEMA IF NOT EXISTS multivrs;
CREATE OR REPLACE FUNCTION multivrs.claims() RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT nullif(current_setting('multivrs.claims', true), '')::jsonb $$;
CREATE OR REPLACE FUNCTION multivrs.user_id() RETURNS text
  LANGUAGE sql STABLE SET search_path = ''
  AS $$ SELECT multivrs.claims() ->> 'sub' $$;
COMMENT ON FUNCTION multivrs.user_id() IS
  'The signed-in person making an API request, or null';
`;

/**
 * Get a database ready for the API. Safe to repeat, and needed again once
 * its data was put back, as backups carry no permissions.
 */
export async function prepareDataApi(login: DatabaseLogin) {
  await createApiRole(login);
  await createLiveLogin(login);
  const role = escapeIdentifier(apiRoleOf(login));
  await withDatabase(login, (client) =>
    inTransaction(
      client,
      `${WHO_IS_ASKING}
       GRANT USAGE ON SCHEMA public, multivrs TO ${role};
       GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
       GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${role};
       ALTER DEFAULT PRIVILEGES IN SCHEMA public
         GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role};
       ALTER DEFAULT PRIVILEGES IN SCHEMA public
         GRANT USAGE ON SEQUENCES TO ${role};`,
    ),
  );
}

export async function inTransaction(client: Client, sql: string) {
  try {
    await client.query("BEGIN");
    // Set by the database itself while it's over a limit; rules aren't data.
    await client.query("SET TRANSACTION READ WRITE");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof DatabaseError)
      throw new ValidationError(error.message);
    throw error;
  }
}

interface TableRow {
  name: string;
  open: boolean;
  live: boolean;
  columns: { name: string; type: string }[];
  policies: { name: string; note: string | null }[];
}

/** Every table the API could reach, and who may do what with its rows. */
export async function listApiTables(login: DatabaseLogin): Promise<ApiTable[]> {
  const { rows } = await withDatabase(login, (client) =>
    client.query<TableRow>(
      `SELECT c.relname AS name, c.relrowsecurity AS open,
              EXISTS (SELECT FROM pg_publication_tables p
                       WHERE p.pubname = '${LIVE_PUBLICATION}' AND p.schemaname = 'public'
                         AND p.tablename = c.relname) AS live,
              (SELECT coalesce(json_agg(json_build_object(
                        'name', a.attname,
                        'type', format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum), '[]')
                 FROM pg_attribute a
                WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
              (SELECT coalesce(json_agg(json_build_object(
                        'name', p.polname,
                        'note', obj_description(p.oid, 'pg_policy'))), '[]')
                 FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        ORDER BY c.relname`,
    ),
  );
  return rows.map(({ columns, live, name, open, policies }) => {
    const ours = new Map(policies.map((policy) => [policy.name, policy.note]));
    const rule = (action: ApiAction) => ruleFrom(ours.get(policyName(action)));
    return {
      name,
      columns,
      open,
      live,
      rules: {
        select: rule("select"),
        insert: rule("insert"),
        update: rule("update"),
        delete: rule("delete"),
      },
      otherPolicies: policies.filter(
        (policy) => !API_ACTIONS.some((one) => policyName(one) === policy.name),
      ).length,
    };
  });
}

function ruleFrom(note: string | null | undefined): ApiRule {
  if (!note) return { who: "nobody" };
  try {
    return storedRuleSchema.parse(JSON.parse(note));
  } catch {
    return { who: "nobody" };
  }
}

/** The rule as a condition on a row, or null for nobody. */
function condition(rule: ApiRule, table: ApiTable): string | null {
  switch (rule.who) {
    case "nobody":
      return null;
    case "everyone":
      return "true";
    case "signed_in":
      return "(SELECT multivrs.user_id()) IS NOT NULL";
    case "owner": {
      const column = table.columns.find((one) => one.name === rule.column);
      if (!column) {
        throw new ValidationError(
          `${table.name} has no column called ${rule.column}`,
        );
      }
      // Asked once per request, not once per row. Compared as text, as an id
      // that isn't a number must not break a table keyed by numbers.
      return `${escapeIdentifier(column.name)}::text = (SELECT multivrs.user_id())`;
    }
    case "custom":
      return `(${rule.sql}\n)`;
  }
}

/** Open a table to the API with these rules, or close it. */
export async function setApiRules(
  login: DatabaseLogin,
  input: {
    table: string;
    open: boolean;
    rules: Record<ApiAction, ApiRule>;
  },
) {
  const tables = await listApiTables(login);
  const table = tables.find((one) => one.name === input.table);
  if (!table) throw new ValidationError("That table isn't there any more");
  const name = `public.${escapeIdentifier(table.name)}`;
  const sql = API_ACTIONS.map(
    (action) => `DROP POLICY IF EXISTS ${policyName(action)} ON ${name};`,
  );
  if (input.open) {
    sql.push(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`);
    for (const action of API_ACTIONS) {
      const rule = input.rules[action];
      const test = condition(rule, table);
      if (!test) continue;
      const using = action === "insert" ? "" : ` USING (${test})`;
      const check =
        action === "insert" || action === "update"
          ? ` WITH CHECK (${test})`
          : "";
      sql.push(
        `CREATE POLICY ${policyName(action)} ON ${name} FOR ${action.toUpperCase()}${using}${check};`,
        `COMMENT ON POLICY ${policyName(action)} ON ${name} IS ${escapeLiteral(JSON.stringify(rule))};`,
      );
    }
  } else if (table.otherPolicies === 0) {
    sql.push(`ALTER TABLE ${name} DISABLE ROW LEVEL SECURITY;`);
  } else {
    throw new ValidationError(
      `${table.name} has rules of its own, made in SQL. Remove those first.`,
    );
  }
  await withDatabase(login, (client) => inTransaction(client, sql.join("\n")));
}

/**
 * Let apps watch a table's rows, or stop. Postgres then logs each changed
 * row whole, so the service can tell whom a change matters to.
 */
export async function setLiveTable(
  login: DatabaseLogin,
  input: { table: string; live: boolean },
) {
  const table = (await listApiTables(login)).find(
    (one) => one.name === input.table,
  );
  if (!table) throw new ValidationError("That table isn't there any more");
  if (table.live === input.live) return;
  if (input.live) await createLiveLogin(login);
  const name = `public.${escapeIdentifier(table.name)}`;
  await withDatabase(login, async (client) => {
    const { rows } = await client.query<{ partitioned: boolean }>(
      "SELECT relkind = 'p' AS partitioned FROM pg_class WHERE oid = $1::regclass",
      [name],
    );
    if (rows[0]?.partitioned) {
      throw new ValidationError("A table split into partitions can't be live");
    }
    await inTransaction(
      client,
      input.live
        ? `${MAKE_LIVE_PUBLICATION}
           ALTER PUBLICATION ${LIVE_PUBLICATION} ADD TABLE ${name};
           ALTER TABLE ${name} REPLICA IDENTITY FULL;`
        : `ALTER PUBLICATION ${LIVE_PUBLICATION} DROP TABLE ${name};
           ALTER TABLE ${name} REPLICA IDENTITY DEFAULT;`,
    );
  });
}
