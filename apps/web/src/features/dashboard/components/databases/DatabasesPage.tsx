"use client";

import Link from "next/link";
import { useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import {
  LiveDatabase,
  LiveKeyRound,
  LivePlus,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { databaseAreaEyebrow } from "@/features/dashboard/constants/database-area";
import type { DatabaseLocationOption } from "@/features/dashboard/constants/database-options";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  AccountDatabaseUsage,
  DashboardDatabase,
} from "@/features/dashboard/types/database.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { CreateDatabaseDialog } from "./CreateDatabaseDialog";
import { DatabaseUsageNote } from "./DatabaseUsageNote";
import { DATABASE_STATUS } from "./database-status";

interface DatabasesPageProps {
  databases: DashboardDatabase[];
  projects: DomainProjectOption[];
  teamSlug: string;
  scope: string;
  /** False where no database server is set up, e.g. a fresh environment. */
  configured: boolean;
  /** The account's plan, and what its databases use of it. */
  usage: AccountDatabaseUsage;
  /** Where databases can live, with their Postgres versions. */
  locations: DatabaseLocationOption[];
}

/** Every database in scope, and the way to make a new one. */
export function DatabasesPage({
  databases,
  projects,
  teamSlug,
  scope,
  configured,
  usage,
  locations,
}: DatabasesPageProps) {
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const databasesHref = `/${teamSlug}/${scope}/databases`;
  const addOnHref = `/${teamSlug}/~/settings#add-ons`;
  const needle = query.trim().toLowerCase();
  const visible = databases.filter(
    (database) =>
      database.name.includes(needle) ||
      (database.project?.name.toLowerCase().includes(needle) ?? false),
  );
  // A database can live on the account, so no project is needed. Inside a
  // project's own scope it goes to that project.
  const full =
    usage.includedDatabases !== null &&
    usage.databases >= usage.includedDatabases &&
    (usage.plan === "free" || !usage.paysForExtra);
  const canCreate =
    configured && !full && (scope === "~" || projects.length > 0);
  const createButton = (
    <Button
      data-icon-trigger
      disabled={!canCreate}
      onClick={() => setCreateOpen(true)}
      size="sm"
      variant="hero"
    >
      <LivePlus strokeWidth={2} />
      Create database
    </Button>
  );

  return (
    <PageBody>
      <DashboardPageHeader
        actions={createButton}
        description="Postgres databases for your projects. Browse tables and run SQL here."
        eyebrow={databaseAreaEyebrow(scope)}
        title="Databases"
      />

      {configured || databases.length ? (
        <DatabaseUsageNote billingHref={addOnHref} usage={usage} />
      ) : null}

      {usage.plan === "free" && !configured && !databases.length ? (
        <DashCard>
          <EmptyState
            actions={
              <Link
                className={buttonVariants({ size: "sm", variant: "hero" })}
                href={addOnHref}
              >
                Turn on Multivrs Database
              </Link>
            }
            description="Postgres databases for your projects come with the Multivrs Database add-on on Pro: 3 with 10 GB each, with metrics, logs and nightly backups."
            glyph={LiveDatabase}
            title="Databases are a Pro add-on"
          />
        </DashCard>
      ) : !configured ? (
        <DashCard>
          <EmptyState
            description="There's no database server connected to this environment yet, so databases can't be created here."
            glyph={LiveDatabase}
            title="Databases aren't connected here"
          />
        </DashCard>
      ) : databases.length ? (
        <>
          <DashboardSearchInput
            clearable
            onValueChange={setQuery}
            placeholder="Search databases"
            value={query}
          />
          <DashCard>
            <div className="divide-y divide-hairline p-1.5">
              {visible.map((database) => (
                <DatabaseRow
                  database={database}
                  href={`${databasesHref}/${database.id}`}
                  key={database.id}
                  showProject={scope === "~"}
                />
              ))}
              {visible.length ? null : (
                <p className="py-14 text-center text-[13px] text-muted-foreground">
                  No databases match “{query}”.
                </p>
              )}
            </div>
          </DashCard>
        </>
      ) : (
        <DashCard>
          <EmptyState
            actions={canCreate ? createButton : undefined}
            description={
              projects.length
                ? "Create a Postgres database and its connection string is saved to your project, ready for its next deployment."
                : "Create a Postgres database and connect to it from anywhere."
            }
            glyph={LiveDatabase}
            title="No databases yet"
          />
        </DashCard>
      )}
      {canCreate ? (
        <CreateDatabaseDialog
          account={teamSlug}
          allowNoProject={scope === "~"}
          databasesHref={databasesHref}
          locations={locations}
          onOpenChange={setCreateOpen}
          open={createOpen}
          projects={projects}
        />
      ) : null}
    </PageBody>
  );
}

function DatabaseRow({
  database,
  href,
  showProject,
}: {
  database: DashboardDatabase;
  href: string;
  showProject: boolean;
}) {
  const { label, tone } = DATABASE_STATUS[database.status];
  return (
    <div className="group relative flex min-h-16 items-center gap-3 rounded-tile px-3 py-2.5 transition-colors hover:bg-foreground/[0.03] sm:gap-4">
      <span className="surface-inset relative grid size-9 shrink-0 place-items-center rounded-tile text-muted-foreground">
        <LiveDatabase className="size-4" strokeWidth={1.75} />
        <StatusOrb
          className="absolute -right-0.5 -top-0.5"
          label={label}
          tone={tone}
        />
      </span>
      <div className="min-w-0 flex-1">
        <Link
          className="truncate font-geist-mono text-[13.5px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-tile focus-visible:after:ring-2 focus-visible:after:ring-ring"
          href={href}
        >
          {database.name}
        </Link>
        <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
          {database.status === "paused" ? "Paused · " : null}
          Postgres {database.postgresVersion} · {database.location} · created{" "}
          {relativeTime(database.createdAt)}
        </p>
      </div>
      {database.environmentKey ? (
        <span className="hidden shrink-0 items-center gap-1.5 font-geist-mono text-[11.5px] text-muted-foreground md:inline-flex">
          <LiveKeyRound className="size-3" strokeWidth={2} />
          {database.environmentKey}
        </span>
      ) : null}
      {showProject && database.project ? (
        <span className="hidden shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary md:inline-flex">
          {database.project.name}
        </span>
      ) : null}
    </div>
  );
}
