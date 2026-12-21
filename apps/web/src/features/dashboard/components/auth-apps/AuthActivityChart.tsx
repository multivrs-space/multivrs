import { labelStride, niceCeil } from "@/components/dashboard/lib/chart-math";
import type {
  AuthOverviewBy,
  AuthOverviewPeriod,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import {
  AUTH_PERIOD,
  periodLabel,
  periodTitle,
  readoutSide,
} from "./auth-periods";

type Series = "returning" | "back" | "new" | "left_count";

/** Three steps of one purple for the people here, grey for those gone. */
const FILL: Record<Series, string> = {
  back: "bg-primary",
  left_count: "bg-muted-foreground/75",
  new: "bg-[color-mix(in_oklab,var(--primary)_55%,white)]",
  returning: "bg-[color-mix(in_oklab,var(--primary)_68%,black)]",
};

const count = new Intl.NumberFormat("en");

function seriesNames(by: AuthOverviewBy): Record<Series, string> {
  return {
    back: "Back after a gap",
    left_count: "Didn't come back",
    new: "New",
    returning: `Here ${AUTH_PERIOD[by].previous} too`,
  };
}

/** Top of the stack first, the way it reads on the chart. */
const ORDER: Series[] = ["new", "back", "returning", "left_count"];

/**
 * Active people per period: who is new, who keeps coming and who came back
 * above the line, and who stopped below it.
 */
export function AuthActivityChart({
  periods,
  by,
  className,
}: {
  periods: AuthOverviewPeriod[];
  by: AuthOverviewBy;
  className?: string;
}) {
  const names = seriesNames(by);
  const active = (period: AuthOverviewPeriod) =>
    period.new + period.back + period.returning;
  const most = Math.max(...periods.map(active), 1);
  const left = Math.max(...periods.map((period) => period.left_count), 0);
  // One whole-number step for both directions, so heights compare.
  const step = Math.max(1, Math.ceil(niceCeil(Math.max(most, left) / 3)));
  const up = Math.ceil(most / step);
  const down = Math.ceil(left / step);
  const zero = (up / (up + down)) * 100;
  const ticks = Array.from({ length: up + down + 1 }, (_, i) => up - i);
  const stride = labelStride(periods.length, 12);
  const phoneStride = labelStride(periods.length, 5);

  return (
    <div className={className}>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-[12px] text-muted-foreground">
        {ORDER.map((series) => (
          <li className="flex items-center gap-1.5" key={series}>
            <span
              aria-hidden="true"
              className={cn("size-2.5 rounded-[3px]", FILL[series])}
            />
            {names[series]}
          </li>
        ))}
      </ul>
      <div aria-hidden="true" className="mt-5 flex h-64 gap-3">
        <div className="relative w-9 shrink-0 text-right font-geist-mono text-[10px] text-muted-foreground">
          {ticks.map((tick, index) => (
            <span
              className="absolute right-0 -translate-y-1/2 leading-none"
              key={tick}
              style={{ top: `${(index / (up + down)) * 100}%` }}
            >
              {count.format(Math.abs(tick * step))}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          {ticks.map((tick, index) => (
            <span
              className={cn(
                "absolute inset-x-0 border-t",
                tick === 0
                  ? "border-foreground/30"
                  : "border-hairline border-dashed",
              )}
              key={tick}
              style={{ top: `${(index / (up + down)) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex">
            {periods.map((period, index) => (
              <div
                className="group/col relative h-full min-w-0 flex-1 transition-colors hover:bg-foreground/[0.04]"
                key={period.start}
              >
                <div
                  className="mx-auto flex w-[58%] max-w-9 flex-col justify-end gap-0.5 pb-0.5"
                  style={{ height: `${zero}%` }}
                >
                  {(["new", "back", "returning"] as const).map((series) =>
                    period[series] ? (
                      <span
                        className={cn(
                          "min-h-0.5 w-full shrink rounded-[2px] first:rounded-t-[4px]",
                          FILL[series],
                          !period.complete && "opacity-75",
                        )}
                        key={series}
                        style={{
                          height: `${(period[series] / (step * up)) * 100}%`,
                        }}
                      />
                    ) : null,
                  )}
                </div>
                {period.left_count ? (
                  <div
                    className="mx-auto w-[58%] max-w-9 pt-0.5"
                    style={{ height: `${100 - zero}%` }}
                  >
                    <span
                      className={cn(
                        "block min-h-0.5 w-full rounded-[2px] rounded-b-[4px]",
                        FILL.left_count,
                      )}
                      style={{
                        height: `${(period.left_count / (step * down)) * 100}%`,
                      }}
                    />
                  </div>
                ) : null}
                <div
                  className={cn(
                    "surface-raised pointer-events-none absolute top-1 z-10 w-max rounded-tile px-3 py-2.5 text-[11.5px] opacity-0 transition-opacity duration-150 group-hover/col:opacity-100",
                    readoutSide(index, periods.length),
                  )}
                >
                  <p className="text-muted-foreground">
                    {periodTitle(period, by)}
                  </p>
                  <p className="figure mt-0.5 text-[13px] font-semibold">
                    {count.format(active(period))} active
                  </p>
                  <ul className="mt-1.5 grid gap-1">
                    {ORDER.filter(
                      (series) => series !== "left_count" || period.complete,
                    ).map((series) => (
                      <li className="flex items-center gap-2" key={series}>
                        <span
                          className={cn("size-2 rounded-[2px]", FILL[series])}
                        />
                        <span className="text-muted-foreground">
                          {names[series]}
                        </span>
                        <span className="figure ml-auto pl-4">
                          {count.format(period[series])}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="mt-2 ml-12 flex h-4">
        {periods.map((period, index) => (
          <span className="relative min-w-0 flex-1" key={period.start}>
            <span
              className={cn(
                "absolute top-0 left-1/2 hidden -translate-x-1/2 font-geist-mono text-[10px] whitespace-nowrap text-muted-foreground",
                index % phoneStride === 0 && "max-sm:block",
                index % stride === 0 && "sm:block",
              )}
            >
              {periodLabel(period, by)}
            </span>
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Active people by {AUTH_PERIOD[by].one}</caption>
        <thead>
          <tr>
            <th scope="col">Period</th>
            {ORDER.map((series) => (
              <th key={series} scope="col">
                {names[series]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {periods.map((period) => (
            <tr key={period.start}>
              <th scope="row">{periodTitle(period, by)}</th>
              {ORDER.map((series) => (
                <td key={series}>{period[series]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
