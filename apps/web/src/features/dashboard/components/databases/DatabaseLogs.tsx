"use client";

import { useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveRefresh, LiveScrollText } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import type {
  DatabaseLogRange,
  DatabaseLogs as Logs,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";
import { useDatabaseResource } from "./use-database-resource";

const LEVEL_TONE: Record<string, string> = {
  ERROR: "text-rose-700 dark:text-rose-300",
  FATAL: "text-rose-700 dark:text-rose-300",
  PANIC: "text-rose-700 dark:text-rose-300",
  WARNING: "text-amber-700 dark:text-amber-300",
};

const time = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** The server's log for this database: errors, slow statements and lock waits. */
export function DatabaseLogs({ databaseId }: { databaseId: string }) {
  const [range, setRange] = useState<DatabaseLogRange>("1h");
  const { data, error, loading, reload } = useDatabaseResource<Logs>(
    `/api/databases/${databaseId}/logs?range=${range}`,
    "Logs didn't load",
  );

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] text-muted-foreground">
          Errors, statements slower than a second, and lock waits. Newest first.
        </p>
        <div className="flex items-center gap-2">
          <SegmentedControl
            aria-label="Range"
            onChange={setRange}
            options={[
              { label: "1 hour", value: "1h" },
              { label: "24 hours", value: "24h" },
              { label: "7 days", value: "7d" },
            ]}
            value={range}
          />
          <Button
            aria-label="Refresh logs"
            disabled={loading}
            onClick={() => void reload()}
            size="icon"
            variant="ghost"
          >
            {loading ? <Spinner /> : <LiveRefresh className="size-4" />}
          </Button>
        </div>
      </div>

      {error ? (
        <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
      ) : !data ? (
        <div className="grid min-h-48 place-items-center">
          <Spinner />
        </div>
      ) : !data.configured ? (
        <DashCard>
          <EmptyState
            description="Logs aren't available for databases in this environment yet."
            glyph={LiveScrollText}
            title="No logs here"
          />
        </DashCard>
      ) : data.lines.length === 0 ? (
        <DashCard>
          <EmptyState
            description="Nothing went wrong and nothing ran slowly in this period."
            glyph={LiveScrollText}
            title="No log lines"
          />
        </DashCard>
      ) : (
        <DashCard>
          <ol className="divide-y divide-border/60 font-geist-mono text-[12px]">
            {data.lines.map((line) => (
              <li
                className="grid grid-cols-[auto_auto_1fr] gap-x-4 px-5 py-2"
                key={line.id}
              >
                <time
                  className="text-muted-foreground tabular-nums"
                  dateTime={line.at}
                >
                  {time.format(new Date(line.at))}
                </time>
                <span
                  className={cn(
                    "w-16 font-medium",
                    LEVEL_TONE[line.level] ?? "text-muted-foreground",
                  )}
                >
                  {line.level}
                </span>
                <span className="min-w-0 break-words whitespace-pre-wrap">
                  {line.message}
                </span>
              </li>
            ))}
          </ol>
          {data.truncated ? (
            <p className="border-t border-border/60 px-5 py-3 text-[12px] text-muted-foreground">
              Showing the newest {data.lines.length} lines. Pick a shorter range
              to see everything in it.
            </p>
          ) : null}
        </DashCard>
      )}
    </div>
  );
}
