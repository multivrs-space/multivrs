import { METER_CATALOG, RESOURCE_LIMITS } from "./billing.catalog";

type CardPlan = "hobby" | "pro";

/** Amounts we hold ourselves, so a card can never promise another one. */
const OURS = /data transfer|bandwidth|egress|\bdatabases?\b|realtime/i;

/** "3 mailboxes" in the plan's own words, made the enforced number. */
function withEnforcedMailboxes(line: string, plan: CardPlan): string {
  const count = RESOURCE_LIMITS.mailboxes[plan] ?? 0;
  return line.replace(
    /\b\d+ mailbox(es)?\b/i,
    `${count} ${count === 1 ? "mailbox" : "mailboxes"}`,
  );
}

const GIGABYTE = 1024n ** 3n;

function metered(metric: string, plan: CardPlan): bigint {
  const meter = METER_CATALOG[metric];
  return (plan === "hobby" ? meter?.hobbyAllowance : meter?.proAllowance) ?? 0n;
}

const gigabytes = (metric: string, plan: CardPlan) =>
  `${metered(metric, plan) / GIGABYTE} GB`;

/**
 * A plan card's lines: those written on the plan in Stripe, with the amounts
 * of what we meter taken from the limits that are really enforced.
 */
export function planCardFeatures(plan: CardPlan, written: string[]): string[] {
  const people = RESOURCE_LIMITS.auth_active_users[plan] ?? 0;
  const messages = metered("realtime_messages", plan) / 1_000_000n;
  return [
    ...written
      .filter((line) => !OURS.test(line))
      .map((line) => withEnforcedMailboxes(line, plan)),
    `${gigabytes("fast_data_transfer", plan)} fast data transfer, ${gigabytes("blob_storage_size", plan)} file storage`,
    plan === "hobby"
      ? `${RESOURCE_LIMITS.databases.hobby} Postgres databases, 1 GB each`
      : `Database add-on: ${RESOURCE_LIMITS.databases.pro} databases, 10 GB each`,
    `Multivrs Auth for ${people.toLocaleString("en")} monthly users`,
    `${messages}M realtime messages a month`,
  ];
}
