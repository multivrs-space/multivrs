"use client";

import { useState } from "react";
import { Sparkline } from "@/components/dashboard/charts/Sparkline";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { formatBytes, formatDuration } from "@/components/dashboard/lib/units";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import type { AnimatedIcon } from "@/components/icons/animated";
import {
  LiveActivity,
  LiveDatabase,
  LiveGauge,
  LiveNetwork,
  LiveRefresh,
  LiveSearchCode,
  LiveTable,
  LiveZap,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import type {
  DatabaseMetricsRange,
  DatabaseMetrics as Metrics,
} from "@/features/dashboard/types/database.types";
import { useDatabaseResource } from "./use-database-resource";

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function percent(ratio: number | null): string {
  return ratio === null
    ? "—"
    : `${(ratio * 100).toFixed(ratio > 0.999 ? 1 : 0)}%`;
}

function MetricCard({
  title,
  description,
  icon,
  value,
  series,
}: {
  title: string;
  description: string;
  icon: AnimatedIcon;
  value: string;
  series: number[];
}) {
  return (
    <DashCard aria-label={title}>
      <DashCardHeader description={description} icon={icon} title={title} />
      <p className="figure px-5 pt-4 text-[26px] font-semibold leading-none">
        {value}
      </p>
      <Sparkline
        className="mt-3 h-20 w-full"
        label={`${title} over time`}
        values={series.length ? series : [0]}
      />
    </DashCard>
  );
}

/** How the database is used: storage, connections, traffic, and its slowest statements. */
export function DatabaseMetrics({
  databaseId,
  canEdit,
}: {
  databaseId: string;
  canEdit: boolean;
}) {
  const [range, setRange] = useState<DatabaseMetricsRange>("24h");
  const { data, error, loading, reload } = useDatabaseResource<Metrics>(
    `/api/databases/${databaseId}/metrics?range=${range}`,
    "Metrics didn't load",
  );

  const header = (
    <div className="flex items-center justify-between gap-3">
      <p className="text-[12.5px] text-muted-foreground">
        Measured every hour{data?.connections ? "; connections are live" : ""}.
      </p>
      <div className="flex items-center gap-2">
        <SegmentedControl
          aria-label="Range"
          onChange={setRange}
          options={[
            { label: "24 hours", value: "24h" },
            { label: "7 days", value: "7d" },
          ]}
          value={range}
        />
        <Button
          aria-label="Refresh metrics"
          disabled={loading}
          onClick={() => void reload()}
          size="icon"
          variant="ghost"
        >
          {loading ? <Spinner /> : <LiveRefresh className="size-4" />}
        </Button>
      </div>
    </div>
  );

  if (error) {
    return (
      <div className="grid gap-4">
        {header}
        <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="grid gap-4">
        {header}
        <div className="grid min-h-48 place-items-center">
          <Spinner />
        </div>
      </div>
    );
  }

  const { points, storage, connections, statements } = data;
  const sum = (pick: (point: (typeof points)[number]) => number) =>
    points.reduce((total, point) => total + pick(point), 0);
  const hits = points.filter((point) => point.cacheHitRatio !== null);
  const cacheHit = hits.length
    ? hits.reduce((total, point) => total + (point.cacheHitRatio ?? 0), 0) /
      hits.length
    : null;
  const used = storage.usedBytes;

  return (
    <div className="grid gap-4">
      {header}
      {points.length === 0 ? (
        <DashCard>
          <EmptyState
            description="Charts fill in after the database has been measured twice, an hour apart."
            glyph={LiveActivity}
            title="No readings yet"
          />
        </DashCard>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <MetricCard
          description={
            storage.limitBytes === null
              ? "On disk"
              : `Of ${formatBytes(storage.limitBytes)} on your plan`
          }
          icon={LiveDatabase}
          series={points.map((point) => point.sizeBytes)}
          title="Storage"
          value={used === null ? "—" : formatBytes(used)}
        />
        <MetricCard
          description={
            connections
              ? `${connections.active} active, ${connections.idle} idle · limit ${connections.limit}`
              : "Open at each reading"
          }
          icon={LiveNetwork}
          series={points.map((point) => point.connections)}
          title="Connections"
          value={connections ? String(connections.total) : "—"}
        />
        <MetricCard
          description={`Committed${sum((point) => point.rollbacks) ? `, ${compact.format(sum((point) => point.rollbacks))} rolled back` : ""}`}
          icon={LiveZap}
          series={points.map((point) => point.commits)}
          title="Transactions"
          value={compact.format(sum((point) => point.commits))}
        />
        <MetricCard
          description="Scanned by queries"
          icon={LiveSearchCode}
          series={points.map((point) => point.rowsRead)}
          title="Rows read"
          value={compact.format(sum((point) => point.rowsRead))}
        />
        <MetricCard
          description="Inserted, updated and deleted"
          icon={LiveTable}
          series={points.map((point) => point.rowsWritten)}
          title="Rows written"
          value={compact.format(sum((point) => point.rowsWritten))}
        />
        <MetricCard
          description={`Reads served from memory${sum((point) => point.deadlocks) ? ` · ${sum((point) => point.deadlocks)} deadlocks` : ""}`}
          icon={LiveGauge}
          series={hits.map((point) => (point.cacheHitRatio ?? 0) * 100)}
          title="Cache hits"
          value={percent(cacheHit)}
        />
      </div>

      {canEdit ? (
        <DashCard>
          <DashCardHeader
            description="Where this database spends its time, across every connection since the server last restarted."
            icon={LiveSearchCode}
            title="Slowest statements"
          />
          {statements === null ? (
            <p className="p-5 pt-4 text-[13px] text-muted-foreground">
              Statement statistics aren't available right now.
            </p>
          ) : statements.length === 0 ? (
            <p className="p-5 pt-4 text-[13px] text-muted-foreground">
              No statements recorded yet. They appear once your app runs
              queries.
            </p>
          ) : (
            <div className="overflow-x-auto p-5 pt-4">
              <table className="w-full min-w-[640px] text-left text-[12.5px]">
                <thead className="text-[11.5px] text-muted-foreground">
                  <tr>
                    <th className="pb-2 font-medium">Statement</th>
                    <th className="pb-2 text-right font-medium">Calls</th>
                    <th className="pb-2 text-right font-medium">Average</th>
                    <th className="pb-2 text-right font-medium">Total</th>
                    <th className="pb-2 text-right font-medium">Rows</th>
                  </tr>
                </thead>
                <tbody>
                  {statements.map((statement) => (
                    <tr
                      className="border-t border-border/60 align-top"
                      key={statement.id}
                    >
                      <td className="max-w-[420px] py-2 pr-4">
                        <code
                          className="line-clamp-2 font-geist-mono text-[12px] break-all"
                          title={statement.query}
                        >
                          {statement.query}
                        </code>
                      </td>
                      <td className="figure py-2 text-right">
                        {compact.format(statement.calls)}
                      </td>
                      <td className="figure py-2 text-right">
                        {statement.meanMs} ms
                      </td>
                      <td className="figure py-2 text-right">
                        {formatDuration(statement.totalMs)}
                      </td>
                      <td className="figure py-2 text-right">
                        {compact.format(statement.rows)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DashCard>
      ) : null}
    </div>
  );
}
