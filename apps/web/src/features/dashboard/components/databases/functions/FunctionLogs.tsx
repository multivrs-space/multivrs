"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveScrollText } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { FunctionLog } from "@/features/dashboard/types/database-functions.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";

const PAGE = 100;
const NEWS_EVERY = 3_000;

const time = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const FROM: Record<string, string> = {
  call: "called",
  live: "live",
  job: "scheduled",
  http: "address",
  function: "by a function",
};

/** What ran, how long it took and what it said. New ones show up by themselves. */
export function FunctionLogs({
  only,
  onAll,
  path,
}: {
  /** One function's. */
  only: string | null;
  onAll: () => void;
  path: string;
}) {
  const [which, setWhich] = useState<"all" | "errors">("all");
  const [logs, setLogs] = useState<FunctionLog[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const at = (more: Record<string, string>) =>
    `${path}/logs?${new URLSearchParams({
      ...(which === "errors" && { errors: "true" }),
      ...(only && { function: only }),
      ...more,
    })}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `at` is made of these.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: number | null = null;
    setLogs(null);
    async function next() {
      try {
        // A page nobody looks at has no news to fetch.
        if (last === null || !document.hidden) {
          const found = await apiRequest<FunctionLog[]>(
            at(last === null ? {} : { after: String(last) }),
            "The logs didn't load",
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          if (last === null) {
            setLogs(found);
            setOlder(found.length === PAGE);
            last = found[0]?.id ?? 0;
          } else if (found.length) {
            // These come oldest first.
            last = found.at(-1)?.id ?? last;
            setLogs((shown) => [...found.reverse(), ...(shown ?? [])]);
          }
          setProblem(null);
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setProblem(readableError(error, "The logs didn't load"));
      }
      timer = setTimeout(next, NEWS_EVERY);
    }
    void next();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, only, which]);

  async function loadOlder() {
    const oldest = logs?.at(-1);
    if (!oldest) return;
    setLoadingOlder(true);
    try {
      const found = await apiRequest<FunctionLog[]>(
        at({ before: String(oldest.id) }),
        "The older ones didn't load",
      );
      setLogs((shown) => [...(shown ?? []), ...found]);
      setOlder(found.length === PAGE);
    } catch (error) {
      toast.error(readableError(error, "The older ones didn't load"));
    } finally {
      setLoadingOlder(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {only ? (
          <Button onClick={onAll} size="xs" type="button" variant="raised">
            <span className="font-geist-mono">{only}</span>
            <X aria-label="Show every function" />
          </Button>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">
            Everything that ran in the last 7 days. Newest first.
          </p>
        )}
        <SegmentedControl
          aria-label="Which"
          onChange={setWhich}
          options={[
            { label: "All", value: "all" },
            { label: "Failed", value: "errors" },
          ]}
          value={which}
        />
      </div>
      {problem ? (
        <p className="text-[13px] text-rose-700 dark:text-rose-300">
          {problem}
        </p>
      ) : null}
      {!logs ? (
        problem ? null : (
          <div className="grid min-h-48 place-items-center">
            <Spinner />
          </div>
        )
      ) : logs.length ? (
        <DashCard>
          <ol className="divide-y divide-border/60 font-geist-mono text-[12px]">
            {logs.map((log) => (
              <li className="grid gap-1 px-5 py-2" key={log.id}>
                <p className="flex flex-wrap items-baseline gap-x-4">
                  <time
                    className="text-muted-foreground tabular-nums"
                    dateTime={log.at}
                  >
                    {time.format(new Date(log.at))}
                  </time>
                  <span
                    className={cn(
                      "min-w-0 break-all",
                      log.error && "text-rose-700 dark:text-rose-300",
                    )}
                  >
                    {log.function}
                  </span>
                  <span className="ml-auto text-muted-foreground tabular-nums">
                    {FROM[log.source] ?? log.source} ·{" "}
                    {log.ms.toLocaleString("en-US")} ms
                  </span>
                </p>
                {log.lines.map((line, index) => (
                  <p
                    className={cn(
                      "pl-4 break-words whitespace-pre-wrap text-muted-foreground",
                      line.level === "warn" &&
                        "text-amber-700 dark:text-amber-300",
                      line.level === "error" &&
                        "text-rose-700 dark:text-rose-300",
                    )}
                    // biome-ignore lint/suspicious/noArrayIndexKey: a finished log never changes.
                    key={index}
                  >
                    {line.text}
                  </p>
                ))}
                {log.error ? (
                  <p className="pl-4 break-words whitespace-pre-wrap text-rose-700 dark:text-rose-300">
                    {log.error}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
          {older ? (
            <div className="border-t border-border/60 p-3 text-center">
              <Button
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
                size="sm"
                type="button"
                variant="quiet"
              >
                {loadingOlder ? "Loading…" : "Show older"}
              </Button>
            </div>
          ) : null}
        </DashCard>
      ) : (
        <DashCard>
          <EmptyState
            description={
              which === "errors"
                ? "Nothing failed in the last 7 days."
                : "Each run shows up here with what it logged and how long it took."
            }
            glyph={LiveScrollText}
            title={which === "errors" ? "No failures" : "Nothing ran yet"}
          />
        </DashCard>
      )}
    </div>
  );
}
