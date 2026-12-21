"use client";

import { useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { StatStrip } from "@/components/dashboard/StatStrip";
import {
  LiveActivity,
  LiveChartColumn,
  LiveHistory,
  LiveUsersRound,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import type {
  AuthAppDetail,
  AuthAppOverview,
  AuthOverviewBy,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { AuthActivityChart } from "./AuthActivityChart";
import { AuthQuickStart } from "./AuthQuickStart";
import { AuthTrendCard } from "./AuthTrendCard";
import { useAuthResource } from "./auth-api";
import { AUTH_PERIOD, periodLabel, periodTitle } from "./auth-periods";

const count = new Intl.NumberFormat("en");
const percent = (value: number) => `${Math.round(value)}%`;
const sentence = (text: string) => text[0]?.toUpperCase() + text.slice(1);

/** How many people, whether they stay, and how to connect. */
export function AuthOverview({
  app,
  href,
}: {
  app: AuthAppDetail;
  href: string;
}) {
  const [by, setBy] = useState<AuthOverviewBy>("day");
  const { data, error, loading, reload } = useAuthResource<AuthAppOverview>(
    `/${app.id}/overview?by=${by}`,
    "The numbers didn't load",
  );
  const quickStart = app.canEdit ? (
    <AuthQuickStart app={app} href={href} />
  ) : null;
  const isNew = data?.users.total === 0;

  return (
    <div className="grid gap-4">
      <div className="flex justify-end">
        <SegmentedControl
          aria-label="Group by"
          onChange={setBy}
          options={[
            { label: "Days", value: "day" },
            { label: "Weeks", value: "week" },
            { label: "Months", value: "month" },
          ]}
          value={by}
        />
      </div>
      {error ? (
        <div className="flex items-center gap-3 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
          <Button onClick={reload} size="xs" variant="raised">
            Try again
          </Button>
        </div>
      ) : null}
      {isNew ? quickStart : null}
      {data ? (
        <Numbers className={cn(loading && "opacity-60")} data={data} />
      ) : error ? null : (
        <div className="grid gap-4">
          <span className="skeleton block h-24 w-full rounded-card" />
          <span className="skeleton block h-96 w-full rounded-card" />
        </div>
      )}
      {isNew ? null : quickStart}
    </div>
  );
}

function Numbers({
  data,
  className,
}: {
  data: AuthAppOverview;
  className?: string;
}) {
  // The answer's own grouping, so labels never run ahead of the numbers.
  const { by, periods, retention, users } = data;
  const words = AUTH_PERIOD[by];
  const sum = (pick: (period: (typeof periods)[number]) => number) =>
    periods.reduce((total, period) => total + pick(period), 0);
  const signIns = sum((period) => period.sign_ins);
  const failures = sum((period) => period.failures);
  const signUps = sum((period) => period.sign_ups);
  const attempts = signIns + failures;
  const rate = attempts ? signIns / attempts : null;
  const anyone = periods.some(
    (period) =>
      period.new + period.back + period.returning + period.left_count > 0,
  );
  const next = retention[0];

  return (
    <div className={cn("grid gap-4 transition-opacity", className)}>
      <StatStrip
        stats={[
          { label: "Users", value: count.format(users.total) },
          {
            label: "New",
            value: count.format(users.new),
            hint: "Last 30 days",
          },
          {
            label: "Active",
            value: count.format(users.active),
            hint: "Last 30 days",
          },
          {
            label: "Sign-ins that worked",
            value: rate === null ? "—" : percent(rate * 100),
            hint: attempts
              ? `${count.format(failures)} of ${count.format(attempts)} failed, ${words.span}`
              : "No sign-ins yet",
            tone: rate !== null && rate < 0.7 ? "warn" : "default",
          },
        ]}
      />
      <DashCard>
        <DashCardHeader
          description="Who is new, who keeps coming back, and who stopped."
          icon={LiveActivity}
          title="Active people"
        />
        {anyone ? (
          <AuthActivityChart by={by} className="p-5" periods={periods} />
        ) : (
          <p className="px-5 py-14 text-center text-[13px] text-muted-foreground">
            Nobody has been active in the {words.span}.
          </p>
        )}
      </DashCard>
      <div className="grid gap-4 lg:grid-cols-3">
        <AuthTrendCard
          empty={signIns ? undefined : "Sign-ins show here as they happen."}
          figure={count.format(signIns)}
          hint={sentence(words.span)}
          icon={LiveChartColumn}
          points={periods.map((period) => ({
            key: period.start,
            label: periodLabel(period, by),
            title: periodTitle(period, by),
            value: period.sign_ins,
            detail: period.failures
              ? `worked, ${count.format(period.failures)} failed`
              : undefined,
          }))}
          shape="bars"
          title={`Sign-ins per ${words.one}`}
        />
        <AuthTrendCard
          empty={
            periods.at(-1)?.sign_ups_total
              ? undefined
              : "The running total starts with your first sign-up."
          }
          figure={count.format(periods.at(-1)?.sign_ups_total ?? 0)}
          hint={`${count.format(signUps)} in the ${words.span}`}
          icon={LiveUsersRound}
          points={periods.map((period) => ({
            key: period.start,
            label: periodLabel(period, by),
            title: periodTitle(period, by),
            value: period.sign_ups_total,
            detail: period.sign_ups
              ? `in total, ${count.format(period.sign_ups)} new`
              : "in total",
          }))}
          shape="line"
          title="Total sign-ups"
        />
        <AuthTrendCard
          ceiling={100}
          empty={
            next
              ? undefined
              : `Starts once someone has had a full ${words.one} to come back.`
          }
          figure={next ? percent((next.stayed / next.people) * 100) : "—"}
          format={percent}
          hint={
            next
              ? `Came back the next ${words.one}, of ${count.format(next.people)} who could`
              : "People who come back after signing up"
          }
          icon={LiveHistory}
          points={[
            {
              detail: "by definition",
              key: "0",
              label: `Signed up`,
              title: `The ${words.one} they signed up`,
              value: 100,
            },
            ...retention.map(({ after, people, stayed }) => ({
              detail: `${count.format(stayed)} of ${count.format(people)} people`,
              key: String(after),
              label: `${after} ${after === 1 ? words.one : words.many} later`,
              title: `${after} ${after === 1 ? words.one : words.many} later`,
              value: (stayed / people) * 100,
            })),
          ]}
          shape="line"
          title="Retention"
        />
      </div>
    </div>
  );
}
