"use client";

import { Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { formatBytes } from "@/components/dashboard/lib/units";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { StatStrip } from "@/components/dashboard/StatStrip";
import {
  LiveKeyRound,
  LiveNetwork,
  LiveSquareTerminal,
  LiveTable,
} from "@/components/icons/animated";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { DatabaseDetail } from "@/features/dashboard/types/database.types";

type Snippet = "env" | "psql" | "node" | "prisma" | "drizzle";

/** Where to connect, how big it is, and code to paste. */
export function DatabaseOverview({
  database,
  tablesHref,
}: {
  database: DatabaseDetail;
  tablesHref: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const [snippet, setSnippet] = useState<Snippet>("env");
  const { connection, stats, storage } = database;
  const used = storage.usedBytes;
  const share = storage.limitBytes
    ? storage.sharedBytes / storage.limitBytes
    : null;
  const others = used !== null && storage.sharedBytes > used;
  const url = connection.url;
  const masked = url?.replace(/:([^:@/]+)@/, ":••••••••••••@") ?? null;
  const variable = database.environmentKey ?? "DATABASE_URL";
  const snippets: Record<Snippet, string> = {
    env: `${variable}="${url ?? "postgresql://…"}"`,
    psql: `psql "${url ?? "postgresql://…"}"`,
    node: `import { Pool } from "pg";\n\nconst pool = new Pool({ connectionString: process.env.${variable} });\nconst { rows } = await pool.query("select now()");`,
    prisma: `// prisma.config.ts\nimport "dotenv/config";\nimport { defineConfig, env } from "prisma/config";\n\nexport default defineConfig({\n  schema: "prisma/schema.prisma",\n  datasource: {\n    url: env("${variable}"),\n    // \`migrate dev\` needs a second, empty database to check\n    // migrations against. Create one here and put its URL in:\n    shadowDatabaseUrl: env("SHADOW_${variable}"),\n  },\n});\n\n// Then: npx prisma migrate deploy`,
    drizzle: `// drizzle.config.ts\nimport { defineConfig } from "drizzle-kit";\n\nexport default defineConfig({\n  dialect: "postgresql",\n  schema: "./src/db/schema.ts",\n  dbCredentials: { url: process.env.${variable}! },\n});\n\n// src/db/index.ts\nimport { drizzle } from "drizzle-orm/node-postgres";\n\nexport const db = drizzle(process.env.${variable}!);`,
  };

  return (
    <div className="grid gap-4">
      <StatStrip
        stats={[
          {
            label: "Storage",
            value: used === null ? "—" : formatBytes(used),
            hint:
              storage.limitBytes === null
                ? undefined
                : others
                  ? `${formatBytes(storage.sharedBytes)} of ${formatBytes(storage.limitBytes)} with ${database.environment === "production" ? "Development" : "Production"}`
                  : `of ${formatBytes(storage.limitBytes)}`,
            tone: storage.readOnlyReason
              ? "danger"
              : share !== null && share >= 0.8
                ? "warn"
                : "default",
          },
          {
            label: "Tables",
            value: stats ? stats.tables : "—",
          },
          {
            label: "Postgres",
            value: stats?.version || "—",
          },
          { label: "Created", value: relativeTime(database.createdAt) },
        ]}
      />
      {storage.readOnlyReason === "add_on" ? (
        <div className="rounded-tile border border-rose-500/25 bg-rose-500/[0.04] p-4 text-[13px] leading-relaxed">
          <p className="font-medium text-rose-700 dark:text-rose-300">
            This database is read-only: the Multivrs Database add-on is off.
          </p>
          <p className="mt-1 text-muted-foreground">
            Reads, downloads and backups still work. Turn the add-on back on in
            Billing and writes come back at the next hourly check.
          </p>
        </div>
      ) : storage.readOnlyReason ? (
        <div className="rounded-tile border border-rose-500/25 bg-rose-500/[0.04] p-4 text-[13px] leading-relaxed">
          <p className="font-medium text-rose-700 dark:text-rose-300">
            {storage.readOnlyReason === "databases"
              ? "This database is read-only: it's more than your plan includes."
              : "This database is read-only: it passed its storage limit."}
          </p>
          <p className="mt-1 text-muted-foreground">
            {storage.readOnlyReason === "databases" ? (
              "Reads still work. Turn on paid usage in Billing to keep it for $5 a month, or delete another database. Writes come back at the next hourly check."
            ) : (
              <>
                Reads still work.{" "}
                {database.plan === "free"
                  ? "Turn on the Multivrs Database add-on for 10 GB, or free some space. "
                  : "Turn on paid usage in Billing to keep writing for $0.35 per GB a month, or free some space. "}
                To free space, start a session with{" "}
                <code className="font-geist-mono text-foreground">
                  SET default_transaction_read_only = off;
                </code>{" "}
                then delete what you don't need and run{" "}
                <code className="font-geist-mono text-foreground">VACUUM;</code>
                . Writes come back at the next hourly check.
              </>
            )}
          </p>
        </div>
      ) : null}
      {stats ? null : (
        <p className="text-[12.5px] text-amber-700 dark:text-amber-300">
          The database server didn't answer just now, so size and tables are
          missing. Connection details below still apply.
        </p>
      )}

      <DashCard>
        <DashCardHeader
          description="Host, port and login for any Postgres client."
          icon={LiveNetwork}
          title="Connection"
        />
        <dl className="grid gap-px p-5 pt-4 sm:grid-cols-2">
          {[
            ["Host", connection.host],
            ["Port", String(connection.port)],
            ["Database", connection.database],
            ["User", connection.user],
          ].map(([label, value]) => (
            <div
              className="flex min-w-0 items-center justify-between gap-2 rounded-tile px-3 py-2.5 hover:bg-foreground/[0.03]"
              key={label}
            >
              <div className="min-w-0">
                <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
                <dd className="truncate font-geist-mono text-[13px]">
                  {value}
                </dd>
              </div>
              <CopyButton className="shrink-0" text={value ?? ""} />
            </div>
          ))}
        </dl>
        {url && masked ? (
          <div className="mx-5 mb-5 flex min-w-0 items-center gap-1 rounded-tile border border-border/60 py-1.5 pr-1.5 pl-3">
            <code className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
              {revealed ? url : masked}
            </code>
            <button
              aria-label={revealed ? "Hide password" : "Show password"}
              className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
              onClick={() => setRevealed((value) => !value)}
              title={revealed ? "Hide password" : "Show password"}
              type="button"
            >
              {revealed ? (
                <EyeOff className="size-3.5" />
              ) : (
                <Eye className="size-3.5" />
              )}
            </button>
            <CopyButton className="shrink-0" text={url} />
          </div>
        ) : (
          <p className="mx-5 mb-5 text-[12.5px] text-muted-foreground">
            Only people who can edit {database.project?.name ?? "this database"}{" "}
            can see the password.
          </p>
        )}
      </DashCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <DashCard>
          <DashCardHeader
            action={
              <SegmentedControl
                aria-label="Snippet"
                onChange={setSnippet}
                options={[
                  { label: ".env", value: "env" },
                  { label: "psql", value: "psql" },
                  { label: "Node", value: "node" },
                  { label: "Prisma", value: "prisma" },
                  { label: "Drizzle", value: "drizzle" },
                ]}
                value={snippet}
              />
            }
            icon={LiveSquareTerminal}
            title="Connect"
          />
          <div className="m-5 mt-4 flex min-w-0 items-start rounded-tile border border-border/60 bg-foreground/[0.02]">
            <pre className="min-w-0 flex-1 overflow-x-auto p-3.5 font-geist-mono text-[12px] leading-relaxed whitespace-pre">
              {revealed || !url
                ? snippets[snippet]
                : snippets[snippet].replace(url, masked ?? url)}
            </pre>
            {url ? (
              <CopyButton className="m-2 shrink-0" text={snippets[snippet]} />
            ) : null}
          </div>
        </DashCard>
        <DashCard>
          <DashCardHeader icon={LiveKeyRound} title="Environment variable" />
          <div className="grid gap-3 p-5 pt-4 text-[13px] leading-relaxed text-muted-foreground">
            {database.environment === "development" ? (
              <p>
                Put this connection string in{" "}
                <code className="font-geist-mono text-foreground">
                  .env.local
                </code>{" "}
                on your computer. Deployments keep using Production's.
              </p>
            ) : !database.project ? (
              <p>
                This database isn't attached to a project. Add its connection
                string to your app's environment variables to use it from your
                code.
              </p>
            ) : database.environmentKey ? (
              <p>
                Saved to {database.project.name} as{" "}
                <code className="font-geist-mono text-foreground">
                  {database.environmentKey}
                </code>
                . Deployments made from now on can read it.
              </p>
            ) : (
              <p>
                Not saved to {database.project.name}'s environment variables.
                Add the connection string there to use it from your code.
              </p>
            )}
            <Link
              className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-foreground hover:underline"
              data-icon-trigger
              href={tablesHref}
            >
              <LiveTable className="size-3.5" strokeWidth={1.75} />
              Browse tables
            </Link>
          </div>
        </DashCard>
      </div>
    </div>
  );
}
