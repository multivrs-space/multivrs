import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import type { DatabaseView } from "@/features/dashboard/constants/database-navigation";
import type { DashboardAuthApp } from "@/features/dashboard/types/auth-app.types";
import type { DatabaseDetail } from "@/features/dashboard/types/database.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { DatabaseApiView } from "./api/DatabaseApiView";
import { DatabaseAway } from "./DatabaseAway";
import { DatabaseBackups } from "./DatabaseBackups";
import { DatabaseEnvironmentSwitch } from "./DatabaseEnvironmentSwitch";
import { DatabaseLogs } from "./DatabaseLogs";
import { DatabaseMetrics } from "./DatabaseMetrics";
import { DatabaseMove } from "./DatabaseMove";
import { DatabaseOverview } from "./DatabaseOverview";
import { DatabaseSettings } from "./DatabaseSettings";
import { DATABASE_STATUS } from "./database-status";
import { DocumentsView } from "./documents/DocumentsView";
import { FunctionsView } from "./functions/FunctionsView";
import { SqlEditor } from "./sql-editor/SqlEditor";
import { TableEditor } from "./table-editor/TableEditor";

/** One database: how to connect, its tables, a SQL editor and settings. */
export function DatabaseDetailPage({
  authApps,
  database,
  view,
  backHref,
  initialTable,
  projects,
}: {
  /** The account's Auth apps, whose sign-ins the API can trust. */
  authApps: DashboardAuthApp[];
  database: DatabaseDetail;
  view: DatabaseView;
  backHref: string;
  /** "schema.table" to open on the Tables tab. */
  initialTable: string | null;
  /** The account's projects, for its settings. */
  projects: DomainProjectOption[];
}) {
  const href = `${backHref}/${database.id}`;
  const ready = database.status === "ready";
  const status =
    ready && database.storage.readOnlyReason
      ? ({ label: "Read-only", tone: "queued" } as const)
      : DATABASE_STATUS[database.status];
  return (
    // Each environment starts fresh: nothing typed on one stays on the other.
    <PageBody key={database.id}>
      <DashboardPageHeader
        actions={
          <>
            <StatusOrb label={status.label} pill tone={status.tone} />
            <DatabaseEnvironmentSwitch
              backHref={backHref}
              database={database}
            />
          </>
        }
        eyebrow={`${database.project?.name ?? "No project"} · Postgres ${database.stats?.version || database.postgresVersion} · ${database.location}`}
        title={<span className="font-geist-mono">{database.name}</span>}
      />
      {database.environment === "development" ? (
        <p className="rounded-tile border border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-[12.5px] text-amber-800 dark:text-amber-200">
          You're in Development. It has its own data and connection string, for
          building and testing.
        </p>
      ) : null}
      {database.canMove && database.canEdit && database.status !== "moving" ? (
        <DatabaseMove database={database} />
      ) : null}
      {view === "settings" ? (
        <DatabaseSettings
          backHref={backHref}
          database={database}
          projects={projects}
        />
      ) : !ready ? (
        <DatabaseAway database={database} />
      ) : view === "tables" ? (
        <TableEditor
          canEdit={database.canEdit}
          databaseId={database.id}
          initialTable={initialTable}
          sqlHref={database.canEdit ? `${href}?view=sql` : null}
        />
      ) : view === "documents" ? (
        <DocumentsView apiHref={`${href}?view=api`} databaseId={database.id} />
      ) : view === "functions" ? (
        <FunctionsView apiHref={`${href}?view=api`} databaseId={database.id} />
      ) : view === "sql" ? (
        <SqlEditor databaseId={database.id} />
      ) : view === "api" ? (
        <DatabaseApiView
          authApps={authApps}
          databaseId={database.id}
          environment={database.environment}
          key={database.id}
        />
      ) : view === "metrics" ? (
        <DatabaseMetrics canEdit={database.canEdit} databaseId={database.id} />
      ) : view === "logs" ? (
        <DatabaseLogs databaseId={database.id} />
      ) : view === "backups" ? (
        <DatabaseBackups
          databaseId={database.id}
          databaseName={database.name}
          databasesHref={backHref}
        />
      ) : (
        <DatabaseOverview
          database={database}
          tablesHref={`${href}?view=tables`}
        />
      )}
    </PageBody>
  );
}
