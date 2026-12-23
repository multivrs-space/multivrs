"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { Spinner } from "@/components/dashboard/Spinner";
import { type OrbTone, StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveCalendarDays, LiveHistory } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type {
  FunctionCron,
  FunctionJob,
} from "@/features/dashboard/types/database-functions.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";

const DATE = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "medium",
});

const STATE: Record<FunctionJob["state"], { label: string; tone: OrbTone }> = {
  waiting: { label: "Waiting", tone: "queued" },
  running: { label: "Running", tone: "building" },
  done: { label: "Done", tone: "ready" },
  failed: { label: "Failed", tone: "error" },
  cancelled: { label: "Cancelled", tone: "idle" },
};

function everyLine(every: FunctionCron["every"]): string {
  if ("cron" in every) return `${every.cron} (UTC)`;
  for (const [unit, size] of [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ] as const) {
    if (every.seconds % size === 0) {
      const many = every.seconds / size;
      return many === 1 ? `Every ${unit}` : `Every ${many} ${unit}s`;
    }
  }
  return every.seconds === 1
    ? "Every second"
    : `Every ${every.seconds} seconds`;
}

/** What runs again and again, and what was put off until later. */
export function FunctionSchedule({
  canEdit,
  crons,
  path,
}: {
  canEdit: boolean;
  crons: FunctionCron[];
  path: string;
}) {
  const { data, error, loading, reload } = useApiResource<FunctionJob[]>(
    `${path}/jobs`,
    "The schedule didn't load",
  );
  const [cancelling, setCancelling] = useState<string | null>(null);

  async function cancel(id: string) {
    setCancelling(id);
    try {
      await apiRequest(`${path}/jobs`, "It wasn't cancelled", {
        body: { id },
        method: "DELETE",
      });
      reload();
    } catch (failure) {
      toast.error(readableError(failure, "It wasn't cancelled"));
    } finally {
      setCancelling(null);
    }
  }

  return (
    <>
      <DashCard>
        <DashCardHeader
          description="Made with cron(), and changed by deploying."
          icon={LiveCalendarDays}
          title="Again and again"
        />
        {crons.length ? (
          <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
            {crons.map((one) => (
              <li
                className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-2.5 text-[13px]"
                key={one.name}
              >
                <span className="min-w-0 flex-1 font-geist-mono text-[12px]">
                  {one.name}
                </span>
                <span className="font-geist-mono text-[12px]">
                  {everyLine(one.every)}
                </span>
                <span className="w-full text-[11.5px] text-muted-foreground sm:w-52 sm:text-right">
                  {/* Read a while ago, it may have run since. */}
                  {Date.parse(one.next_at) > Date.now()
                    ? `Next ${DATE.format(new Date(one.next_at))}`
                    : "Any moment"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5 text-[13px] text-muted-foreground">
            Nothing yet. Export a cron() to run a function every few minutes, or
            each Monday at nine.
          </p>
        )}
      </DashCard>
      <DashCard>
        <DashCardHeader
          action={
            <Button
              aria-label="Refresh"
              disabled={loading}
              onClick={reload}
              size="icon-sm"
              type="button"
              variant="quiet"
            >
              <RefreshCw className={cn(loading && "animate-spin")} />
            </Button>
          }
          description="What's waiting comes first, then the latest that finished."
          icon={LiveHistory}
          title="Later and lately"
        />
        {error ? (
          <p className="p-5 text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <div className="grid min-h-32 place-items-center">
            <Spinner />
          </div>
        ) : data.length ? (
          <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
            {data.map((job) => (
              <li className="grid gap-1 px-5 py-2.5" key={job.id}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <StatusOrb pill {...STATE[job.state]} />
                  <span className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
                    {job.function}
                  </span>
                  <span className="text-[11.5px] text-muted-foreground">
                    {DATE.format(new Date(job.finished_at ?? job.run_at))}
                  </span>
                  {canEdit && job.state === "waiting" ? (
                    <Button
                      disabled={cancelling === job.id}
                      onClick={() => void cancel(job.id)}
                      size="xs"
                      type="button"
                      variant="raised"
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
                {job.error ? (
                  <p className="font-geist-mono text-[12px] break-words whitespace-pre-wrap text-rose-700 dark:text-rose-300">
                    {job.error}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5 text-[13px] text-muted-foreground">
            Nothing is waiting. A mutation can put work off with
            ctx.scheduler.after.
          </p>
        )}
      </DashCard>
    </>
  );
}
