import { type ReactNode, useId } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import {
  areaPath,
  axisTicks,
  plotPoints,
  smoothPath,
  wholeCeil,
} from "@/components/dashboard/lib/chart-math";
import type { AnimatedIcon } from "@/components/icons/animated";
import { cn } from "@/lib/utils";
import { readoutSide } from "./auth-periods";

export interface TrendPoint {
  key: string;
  /** Under the axis; only the first and last show. */
  label: string;
  /** The readout's heading. */
  title: string;
  value: number;
  /** A second line in the readout. */
  detail?: string;
}

const W = 300;
const H = 100;
const compact = new Intl.NumberFormat("en", { notation: "compact" });

/** One figure and how it has moved, as bars for counts or a line for levels. */
export function AuthTrendCard({
  title,
  icon,
  figure,
  hint,
  points,
  shape,
  ceiling,
  format = (value) => compact.format(value),
  empty,
}: {
  title: string;
  icon: AnimatedIcon;
  figure: string;
  hint: ReactNode;
  points: TrendPoint[];
  shape: "bars" | "line";
  /** Top of the axis; otherwise a round number above the highest value. */
  ceiling?: number;
  format?: (value: number) => string;
  /** Shown in place of the chart when there's nothing to draw. */
  empty?: string;
}) {
  const id = useId();
  const values = points.map((point) => point.value);
  const top = ceiling ?? wholeCeil(Math.max(...values, 0), 2);
  const placed = plotPoints(values, top, W, H);
  return (
    <DashCard>
      <DashCardHeader icon={icon} title={title} />
      <div className="px-5 pt-4">
        <p className="figure text-[26px] leading-none font-semibold tracking-[-0.02em]">
          {figure}
        </p>
        <p className="mt-2 text-[12px] text-muted-foreground">{hint}</p>
      </div>
      {empty ? (
        <p className="m-5 grid min-h-40 flex-1 place-items-center rounded-tile border border-dashed border-hairline px-6 text-center text-[12.5px] leading-relaxed text-muted-foreground">
          {empty}
        </p>
      ) : (
        <div className="p-5">
          <div aria-hidden="true" className="flex h-32 gap-2.5">
            <div className="relative w-8 shrink-0 text-right font-geist-mono text-[10px] text-muted-foreground">
              {axisTicks(top, 2).map((tick, index) => (
                <span
                  className="absolute right-0 -translate-y-1/2 leading-none"
                  key={tick}
                  style={{ top: `${index * 50}%` }}
                >
                  {format(tick)}
                </span>
              ))}
            </div>
            <div className="relative min-w-0 flex-1">
              {[0, 50, 100].map((at) => (
                <span
                  className={cn(
                    "absolute inset-x-0 border-t",
                    at === 100
                      ? "border-foreground/30"
                      : "border-hairline border-dashed",
                  )}
                  key={at}
                  style={{ top: `${at}%` }}
                />
              ))}
              {shape === "line" ? (
                <svg
                  aria-hidden="true"
                  className="absolute inset-0 size-full overflow-visible"
                  preserveAspectRatio="none"
                  viewBox={`0 0 ${W} ${H}`}
                >
                  <defs>
                    <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor="var(--primary)"
                        stopOpacity={0.22}
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--primary)"
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <path d={areaPath(placed, H)} fill={`url(#${id})`} />
                  <path
                    d={smoothPath(placed)}
                    fill="none"
                    stroke="var(--primary)"
                    strokeLinecap="round"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              ) : null}
              <div className="absolute inset-0 flex">
                {points.map((point, index) => (
                  <div
                    className="group/col relative h-full min-w-0 flex-1"
                    key={point.key}
                  >
                    {shape === "bars" ? (
                      point.value ? (
                        <span
                          className="absolute bottom-0 left-1/2 min-h-0.5 w-[62%] max-w-6 -translate-x-1/2 rounded-t-[3px] bg-primary/70 transition-colors group-hover/col:bg-primary"
                          style={{ height: `${(point.value / top) * 100}%` }}
                        />
                      ) : null
                    ) : (
                      <>
                        <span className="absolute inset-y-0 left-1/2 border-l border-foreground/25 opacity-0 group-hover/col:opacity-100" />
                        <span
                          className={cn(
                            "absolute left-1/2 size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-primary ring-2 ring-ink group-hover/col:opacity-100",
                            index === points.length - 1
                              ? "opacity-100"
                              : "opacity-0",
                          )}
                          style={{ bottom: `${(point.value / top) * 100}%` }}
                        />
                      </>
                    )}
                    <div
                      className={cn(
                        "surface-raised pointer-events-none absolute bottom-full z-10 mb-1 w-max rounded-tile px-2.5 py-2 text-[11px] opacity-0 transition-opacity duration-150 group-hover/col:opacity-100",
                        readoutSide(index, points.length),
                      )}
                    >
                      <p className="text-muted-foreground">{point.title}</p>
                      <p className="figure mt-0.5 font-semibold">
                        {format(point.value)}
                        {point.detail ? (
                          <span className="font-normal text-muted-foreground">
                            {" "}
                            {point.detail}
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div
            aria-hidden="true"
            className="mt-2 ml-10.5 flex justify-between font-geist-mono text-[10px] text-muted-foreground"
          >
            <span>{points[0]?.label}</span>
            {points.length > 1 ? <span>{points.at(-1)?.label}</span> : null}
          </div>
          <table className="sr-only">
            <caption>{title}</caption>
            <tbody>
              {points.map((point) => (
                <tr key={point.key}>
                  <th scope="row">{point.title}</th>
                  <td>
                    {format(point.value)} {point.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DashCard>
  );
}
