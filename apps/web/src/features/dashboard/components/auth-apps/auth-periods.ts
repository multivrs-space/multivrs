import type {
  AuthOverviewBy,
  AuthOverviewPeriod,
} from "@/features/dashboard/types/auth-app.types";

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const DAY = format({ day: "numeric", month: "short" });
const MONTH = format({ month: "short" });
const LONG_DAY = format({ day: "numeric", month: "long" });
const LONG_MONTH = format({ month: "long", year: "numeric" });

/** Words for each way of grouping time. */
export const AUTH_PERIOD: Record<
  AuthOverviewBy,
  { one: string; many: string; span: string; previous: string }
> = {
  day: {
    many: "days",
    one: "day",
    previous: "the day before",
    span: "last 30 days",
  },
  month: {
    many: "months",
    one: "month",
    previous: "the month before",
    span: "last 12 months",
  },
  week: {
    many: "weeks",
    one: "week",
    previous: "the week before",
    span: "last 12 weeks",
  },
};

/** Under the axis: "14 Dec", or "Dec" for months. */
export function periodLabel(period: AuthOverviewPeriod, by: AuthOverviewBy) {
  const start = new Date(period.start);
  return by === "month" ? MONTH.format(start) : DAY.format(start);
}

/** In a readout: "Week of 14 December, so far". */
export function periodTitle(period: AuthOverviewPeriod, by: AuthOverviewBy) {
  const start = new Date(period.start);
  const title =
    by === "month"
      ? LONG_MONTH.format(start)
      : by === "week"
        ? `Week of ${LONG_DAY.format(start)}`
        : LONG_DAY.format(start);
  return period.complete ? title : `${title}, so far`;
}

/** Keeps a readout inside the card at either end of a chart. */
export function readoutSide(index: number, length: number): string {
  const at = (index + 0.5) / length;
  if (at < 0.25) return "left-0";
  if (at > 0.75) return "right-0";
  return "left-1/2 -translate-x-1/2";
}
