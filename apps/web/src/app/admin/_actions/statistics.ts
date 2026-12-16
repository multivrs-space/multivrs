import "server-only";

import { connection } from "next/server";

import { prisma } from "@/lib/prisma";

/**
 * Counts across the whole platform for the internal admin overview: people,
 * plans, deploys, domains, mail and databases. Read-only, and counts only:
 * no message bodies, code or customer data are read.
 */

/** Subscription states that still give an account its plan. */
const PAID_STATUSES = ["active", "trialing", "past_due"];
/** Domain orders that were paid for. */
const BOUGHT_DOMAIN_STATUSES = ["paid", "fulfilled"];

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  return new Date(date.getTime() - days * DAY_MS);
}

function later(a: Date | null | undefined, b: Date | null | undefined) {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

/**
 * The last time each person did something we can see: signed in, kept a
 * session alive, used an API token, started a deployment, ran SQL or sent
 * an email. Sessions alone refresh only once a day, so the other signals
 * keep this close to the real last use.
 */
export async function lastActivity(
  userIds?: string[],
): Promise<Map<string, Date>> {
  const only = userIds ? { in: userIds } : undefined;
  const [sessions, tokens, deployments, queries, mail] = await Promise.all([
    prisma.session.groupBy({
      by: ["userId"],
      _max: { updatedAt: true, createdAt: true },
      where: only ? { userId: only } : undefined,
    }),
    prisma.apiToken.groupBy({
      by: ["userId"],
      _max: { lastUsedAt: true },
      where: { lastUsedAt: { not: null }, ...(only ? { userId: only } : {}) },
    }),
    prisma.deployment.groupBy({
      by: ["createdById"],
      _max: { createdAt: true },
      where: { createdById: only ?? { not: null } },
    }),
    prisma.projectDatabaseQuery.groupBy({
      by: ["userId"],
      _max: { updatedAt: true },
      where: only ? { userId: only } : undefined,
    }),
    prisma.mailMessage.groupBy({
      by: ["userId"],
      _max: { createdAt: true },
      where: { direction: "outbound", ...(only ? { userId: only } : {}) },
    }),
  ]);

  const last = new Map<string, Date>();
  const note = (userId: string | null, at: Date | null | undefined) => {
    if (!userId || !at) return;
    const seen = later(last.get(userId), at);
    if (seen) last.set(userId, seen);
  };
  for (const row of sessions) {
    note(row.userId, later(row._max.updatedAt, row._max.createdAt));
  }
  for (const row of tokens) note(row.userId, row._max.lastUsedAt);
  for (const row of deployments) note(row.createdById, row._max.createdAt);
  for (const row of queries) note(row.userId, row._max.updatedAt);
  for (const row of mail) note(row.userId, row._max.createdAt);
  return last;
}

export interface DailyCount {
  day: string;
  count: number;
}

/** Counts per UTC day for the last `days` days, oldest first, zero-filled. */
function perDay(dates: Date[], days: number): DailyCount[] {
  const counts = new Map<string, number>();
  for (const date of dates) {
    const key = date.toISOString().slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const series: DailyCount[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const key = daysAgo(offset).toISOString().slice(0, 10);
    series.push({ day: key, count: counts.get(key) ?? 0 });
  }
  return series;
}

export interface AdminStatistics {
  people: {
    signups: number;
    signupsLast30Days: number;
    signupsPrevious30Days: number;
    signupsLast7Days: number;
    activeToday: number;
    activeLast7Days: number;
    activeLast30Days: number;
    teams: number;
    signupTrend: DailyCount[];
  };
  plans: {
    pro: number;
    enterprise: number;
    paymentIssues: number;
    canceling: number;
    addOns: Array<{ key: string; count: number }>;
  };
  deploys: {
    projects: number;
    deployments: number;
    deploymentsLast30Days: number;
    production: number;
    failedLast30Days: number;
    successRateLast30Days: number | null;
    trend: DailyCount[];
  };
  domains: {
    connected: number;
    verified: number;
    bought: number;
    salesByCurrency: Array<{ currency: string; cents: number }>;
  };
  mail: {
    sent: number;
    received: number;
    sentLast30Days: number;
    receivedLast30Days: number;
    broadcastsSent: number;
    verifiedMailDomains: number;
    mailboxes: number;
  };
  databases: {
    count: number;
    storageBytes: number;
    readOnly: number;
  };
}

export async function getAdminStatistics(): Promise<AdminStatistics> {
  // Everything here is relative to now, so it renders per request.
  await connection();

  const start7 = daysAgo(7);
  const start30 = daysAgo(30);
  const start60 = daysAgo(60);
  const now = Date.now();

  const [
    signups,
    signupsLast30Days,
    signupsPrevious30Days,
    signupsLast7Days,
    teams,
    recentSignups,
    activity,
    planGroups,
    paymentIssues,
    canceling,
    addOnGroups,
    projects,
    deployments,
    recentDeployments,
    production,
    connectedDomains,
    verifiedDomains,
    boughtDomains,
    domainSales,
    mailByDirection,
    mailRecentByDirection,
    broadcastsSent,
    verifiedMailDomains,
    mailboxes,
    databaseTotals,
    readOnlyDatabases,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { createdAt: { gte: start30 } } }),
    prisma.user.count({ where: { createdAt: { gte: start60, lt: start30 } } }),
    prisma.user.count({ where: { createdAt: { gte: start7 } } }),
    prisma.organization.count(),
    prisma.user.findMany({
      where: { createdAt: { gte: start30 } },
      select: { createdAt: true },
    }),
    lastActivity(),
    prisma.billingSubscription.groupBy({
      by: ["planKey"],
      _count: { _all: true },
      where: { status: { in: PAID_STATUSES } },
    }),
    prisma.billingSubscription.count({
      where: { status: { in: ["past_due", "unpaid"] } },
    }),
    prisma.billingSubscription.count({
      where: { status: { in: PAID_STATUSES }, cancelAtPeriodEnd: true },
    }),
    prisma.billingSubscriptionItem.groupBy({
      by: ["productKey"],
      _sum: { quantity: true },
      where: {
        active: true,
        kind: "add_on",
        subscription: { status: { in: PAID_STATUSES } },
      },
    }),
    prisma.project.count(),
    prisma.deployment.count(),
    prisma.deployment.findMany({
      where: { createdAt: { gte: start30 } },
      select: { createdAt: true, status: true },
    }),
    prisma.deployment.count({ where: { target: "production" } }),
    prisma.domain.count(),
    prisma.domain.count({ where: { verified: true } }),
    prisma.domainOrder.count({
      where: { status: { in: BOUGHT_DOMAIN_STATUSES } },
    }),
    prisma.domainOrder.groupBy({
      by: ["currency"],
      _sum: { amount: true },
      where: { status: { in: BOUGHT_DOMAIN_STATUSES } },
    }),
    prisma.mailMessage.groupBy({ by: ["direction"], _count: { _all: true } }),
    prisma.mailMessage.groupBy({
      by: ["direction"],
      _count: { _all: true },
      where: { createdAt: { gte: start30 } },
    }),
    prisma.mailBroadcast.count({ where: { status: "sent" } }),
    prisma.mailDomain.count({ where: { status: "verified" } }),
    prisma.mailbox.count(),
    prisma.projectDatabase.aggregate({
      _count: { _all: true },
      _sum: { sizeBytes: true },
    }),
    prisma.projectDatabase.count({ where: { readOnlyReason: { not: null } } }),
  ]);

  const activeSince = (days: number) =>
    [...activity.values()].filter((at) => now - at.getTime() <= days * DAY_MS)
      .length;
  const plan = (key: string) =>
    planGroups.find((group) => group.planKey === key)?._count._all ?? 0;
  const mailCount = (
    groups: typeof mailByDirection,
    direction: "inbound" | "outbound",
  ) => groups.find((group) => group.direction === direction)?._count._all ?? 0;
  const finished = recentDeployments.filter(
    (deployment) =>
      deployment.status === "ready" || deployment.status === "error",
  );
  const failedLast30Days = recentDeployments.filter(
    (deployment) => deployment.status === "error",
  ).length;

  return {
    people: {
      signups,
      signupsLast30Days,
      signupsPrevious30Days,
      signupsLast7Days,
      activeToday: activeSince(1),
      activeLast7Days: activeSince(7),
      activeLast30Days: activeSince(30),
      teams,
      signupTrend: perDay(
        recentSignups.map((user) => user.createdAt),
        30,
      ),
    },
    plans: {
      pro: plan("pro"),
      enterprise: plan("enterprise"),
      paymentIssues,
      canceling,
      addOns: addOnGroups
        .map((group) => ({
          key: group.productKey,
          count: group._sum?.quantity ?? 0,
        }))
        .filter((addOn) => addOn.count > 0)
        .sort((a, b) => b.count - a.count),
    },
    deploys: {
      projects,
      deployments,
      deploymentsLast30Days: recentDeployments.length,
      production,
      failedLast30Days,
      successRateLast30Days: finished.length
        ? (finished.length - failedLast30Days) / finished.length
        : null,
      trend: perDay(
        recentDeployments.map((deployment) => deployment.createdAt),
        30,
      ),
    },
    domains: {
      connected: connectedDomains,
      verified: verifiedDomains,
      bought: boughtDomains,
      salesByCurrency: domainSales.map((group) => ({
        currency: group.currency,
        cents: group._sum.amount ?? 0,
      })),
    },
    mail: {
      sent: mailCount(mailByDirection, "outbound"),
      received: mailCount(mailByDirection, "inbound"),
      sentLast30Days: mailCount(mailRecentByDirection, "outbound"),
      receivedLast30Days: mailCount(mailRecentByDirection, "inbound"),
      broadcastsSent,
      verifiedMailDomains,
      mailboxes,
    },
    databases: {
      count: databaseTotals._count._all,
      storageBytes: Number(databaseTotals._sum.sizeBytes ?? 0),
      readOnly: readOnlyDatabases,
    },
  };
}
