import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import type { DatabaseView } from "@/features/dashboard/constants/database-navigation";
import type { DatabaseDetail } from "@/features/dashboard/types/database.types";
import { DatabaseBackups } from "./DatabaseBackups";
import { DatabaseLogs } from "./DatabaseLogs";
import { DatabaseMetrics } from "./DatabaseMetrics";
import { DatabaseOverview } from "./DatabaseOverview";
import { DatabaseSettings } from "./DatabaseSettings";
import { SqlEditor } from "./sql-editor/SqlEditor";
import { TableEditor } from "./table-editor/TableEditor";

const STATUS = {
  ready: { label: "Ready", tone: "ready" },
  restoring: { label: "Restoring", tone: "building" },
  error: { label: "Error", tone: "error" },
} as const;

/** One database: how to connect, its tables, a SQL editor and settings. */
export function DatabaseDetailPage({
  database,
  view,
  backHref,
  initialTable,
}: {
  database: DatabaseDetail;
  view: DatabaseView;
  backHref: string;
  /** "schema.table" to open on the Tables tab. */
  initialTable: string | null;
}) {
  const href = `${backHref}/${database.id}`;
  const status = database.storage.readOnly
    ? ({ label: "Read-only", tone: "queued" } as const)
    : STATUS[database.status];
  return (
    <PageBody>
      <DashboardPageHeader
        actions={<StatusOrb label={status.label} pill tone={status.tone} />}
        eyebrow={`${database.project?.name ?? "No project"} · Postgres ${database.stats?.version || database.postgresVersion} · ${database.location}`}
        title={<span className="font-geist-mono">{database.name}</span>}
      />
      {view === "tables" ? (
        <TableEditor
          canEdit={database.canEdit}
          databaseId={database.id}
          initialTable={initialTable}
          sqlHref={database.canEdit ? `${href}?view=sql` : null}
        />
      ) : view === "sql" ? (
        <SqlEditor databaseId={database.id} />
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
      ) : view === "settings" ? (
        <DatabaseSettings backHref={backHref} database={database} />
      ) : (
        <DatabaseOverview
          database={database}
          tablesHref={`${href}?view=tables`}
        />
      )}
    </PageBody>
  );
}
