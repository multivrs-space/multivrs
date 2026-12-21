import Link from "next/link";
import { StatStrip } from "@/components/dashboard/StatStrip";
import {
  type AccountDatabaseUsage,
  DATABASE_IDLE_DAYS,
} from "@/features/dashboard/types/database.types";

/** What the account's databases use of its plan, and what comes after. */
export function DatabaseUsageNote({
  usage,
  billingHref,
}: {
  usage: AccountDatabaseUsage;
  billingHref: string;
}) {
  const { databases, includedDatabases: included, paysForExtra } = usage;
  if (included === null) return null;
  const free = usage.plan === "free";
  return (
    <div className="grid gap-3">
      <StatStrip
        stats={[
          {
            label: free ? "Free databases" : "Databases",
            value: databases,
            hint:
              databases > included
                ? `${included} included, ${databases - included} at $5 a month`
                : `of ${included} included`,
          },
          {
            label: "Storage",
            value: free ? "1 GB" : "10 GB",
            hint: "for each database",
          },
          free
            ? {
                label: "Paused after",
                value: `${DATABASE_IDLE_DAYS} days`,
                hint: "without use; nothing is lost",
              }
            : {
                label: "Beyond that",
                value: paysForExtra ? "$0.35 per GB" : "Off",
                hint: paysForExtra
                  ? "a month, for storage past 10 GB"
                  : "paid usage isn't turned on",
              },
        ]}
      />
      {!free && paysForExtra ? null : (
        <p className="text-[12.5px] text-muted-foreground">
          {free
            ? "Need more, or nightly backups? "
            : "For more databases at $5 a month each, or more storage, "}
          <Link
            className="font-medium text-foreground underline-offset-4 hover:underline"
            href={billingHref}
          >
            {free ? "Turn on Multivrs Database" : "turn on paid usage"}
          </Link>
          .
        </p>
      )}
    </div>
  );
}
