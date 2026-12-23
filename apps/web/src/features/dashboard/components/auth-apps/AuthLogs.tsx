"use client";

import { useEffect, useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveRefresh, LiveScrollText } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type {
  AuthLogEntry,
  AuthLogKind,
  AuthLogPage,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { AuthLogExport } from "./AuthLogExport";
import { authRequest, useAuthResource } from "./auth-api";
import {
  authLogDetail,
  authLogLabel,
  authLogTone,
  deviceLabel,
} from "./auth-log-labels";

const TONES = {
  bad: "bg-rose-500",
  plain: "bg-muted-foreground/40",
  warn: "bg-amber-500",
};

/** The app's history: sign-ins, failures, and what the team changed. */
export function AuthLogs({
  appId,
  canEdit,
}: {
  appId: string;
  canEdit: boolean;
}) {
  const [kind, setKind] = useState<AuthLogKind>("all");
  const { data, error, loading, reload } = useAuthResource<AuthLogPage>(
    `/${appId}/logs?kind=${kind}`,
    "The log didn't load",
  );
  const [older, setOlder] = useState<AuthLogPage | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  // A fresh first page starts the list over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `data` is the trigger.
  useEffect(() => {
    setOlder(null);
    setMoreError(null);
  }, [data]);

  const entries = [...(data?.data ?? []), ...(older?.data ?? [])];
  const next = older ? older.next : (data?.next ?? null);

  async function loadMore() {
    if (next === null || moreBusy) return;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const page = await authRequest<AuthLogPage>(
        `/${appId}/logs?kind=${kind}&before=${next}`,
        "Older entries didn't load",
      );
      setOlder((current) => ({
        data: [...(current?.data ?? []), ...page.data],
        next: page.next,
      }));
    } catch (failure) {
      setMoreError(readableError(failure, "Older entries didn't load"));
    } finally {
      setMoreBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="Show"
          onChange={setKind}
          options={[
            { label: "Everything", value: "all" },
            { label: "People", value: "users" },
            { label: "Failures", value: "failures" },
            { label: "Team", value: "dashboard" },
          ]}
          value={kind}
        />
        <div className="flex items-center gap-2">
          {canEdit ? (
            <a
              className={buttonVariants({
                className: "rounded-full",
                size: "sm",
                variant: "raised",
              })}
              download="auth-logs.csv"
              href={`/api/auth-apps/${appId}/logs/export`}
              title="The latest 50,000 lines"
            >
              Download CSV
            </a>
          ) : null}
          <Button
            aria-label="Refresh"
            disabled={loading}
            onClick={reload}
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
      ) : entries.length === 0 ? (
        <DashCard>
          <EmptyState
            description={
              kind === "failures"
                ? "Nobody has failed to sign in."
                : "Sign-ups, sign-ins and changes show here as they happen."
            }
            glyph={LiveScrollText}
            title="Nothing here yet"
          />
        </DashCard>
      ) : (
        <DashCard className={cn(loading && "opacity-60")}>
          <ol className="divide-y divide-hairline">
            {entries.map((entry) => (
              <LogRow entry={entry} key={entry.id} />
            ))}
          </ol>
        </DashCard>
      )}
      {moreError ? (
        <p className="text-center text-[13px] text-rose-700 dark:text-rose-300">
          {moreError}
        </p>
      ) : null}
      {next !== null && data && !error ? (
        <Button
          className="mx-auto"
          disabled={moreBusy}
          onClick={() => void loadMore()}
          size="sm"
          variant="raised"
        >
          {moreBusy ? "Loading…" : "Load older"}
        </Button>
      ) : null}
      {canEdit ? <AuthLogExport appId={appId} /> : null}
    </div>
  );
}

function LogRow({ entry }: { entry: AuthLogEntry }) {
  const detail = authLogDetail(entry);
  const team = entry.data.by === "dashboard";
  const where = [
    entry.user_agent ? deviceLabel(entry.user_agent) : null,
    entry.ip,
  ]
    .filter(Boolean)
    .join(" · ");
  const who =
    entry.email ??
    (typeof entry.data.email === "string" ? entry.data.email : null) ??
    (entry.user_id ? "Deleted user" : null);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 px-5 py-3 text-[13px] md:grid-cols-[auto_minmax(0,1.1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_5.75rem]">
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 -translate-y-0.5 rounded-full",
          TONES[authLogTone(entry.action)],
        )}
      />
      <span className="min-w-0">
        <span className="font-medium">{authLogLabel(entry.action)}</span>
        {detail ? (
          <span className="text-muted-foreground"> · {detail}</span>
        ) : null}
      </span>
      <span
        className="col-start-2 min-w-0 truncate text-muted-foreground md:col-start-auto md:text-foreground"
        title={who ?? undefined}
      >
        {who ?? (team ? "Your team" : "")}
        {who && team ? (
          <span className="text-muted-foreground"> · by your team</span>
        ) : null}
      </span>
      <span
        className="hidden min-w-0 truncate text-[12px] text-muted-foreground md:block"
        title={where || undefined}
      >
        {where}
      </span>
      <time
        className="col-start-3 row-start-1 shrink-0 text-right text-[12px] text-muted-foreground md:col-start-auto md:row-start-auto"
        dateTime={entry.at}
        title={fullTimestamp(entry.at)}
      >
        {relativeTime(entry.at)}
      </time>
    </li>
  );
}
