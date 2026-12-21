import "server-only";
import { authAdmin, authServiceConfigured } from "@/lib/auth-apps/admin-client";
import {
  metricAllowance,
  resourceLimit,
} from "@/lib/payments/billing-calculation";
import { prisma } from "@/lib/prisma";
import {
  type BillingEntitlements,
  resolveBillingEntitlements,
} from "@/lib/services/billing-entitlement.service";
import { billHeldExtra } from "@/lib/services/billing-held-usage.service";
import { settleUploads } from "@/lib/services/file-storage.service";
import { logWarning } from "@/lib/services/logger.service";
import { createNotification } from "@/lib/services/notification.service";

const HOUR_MS = 60 * 60 * 1000;
const MEGABYTE = 1024 * 1024;
/** No billing period is longer, so nobody over their limit is missed. */
const LONGEST_PERIOD_MS = 32 * 24 * HOUR_MS;

/** What one account holds, added up over its projects or Auth apps. */
interface Held {
  entitlements: BillingEntitlements;
  subject: { id: string | null; ownerId: string };
  amount: number;
}

async function addUp(
  rows: { id: string | null; ownerId: string; amount: number }[],
): Promise<Held[]> {
  const accounts = new Map<string, Held>();
  for (const { amount, ...subject } of rows) {
    const entitlements = await resolveBillingEntitlements(
      subject.ownerId,
      subject.id,
    );
    const account = accounts.get(entitlements.scopeKey);
    if (account) account.amount += amount;
    else accounts.set(entitlements.scopeKey, { entitlements, subject, amount });
  }
  return [...accounts.values()];
}

/** Bill files stored past each account's plan, for this hour. */
async function billFiles(now: Date) {
  const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const sums = await prisma.projectBlob.groupBy({
    by: ["projectId"],
    _sum: { size: true },
  });
  const projects = await prisma.project.findMany({
    where: { id: { in: sums.map((sum) => sum.projectId) } },
    select: { id: true, ownerId: true },
  });
  const held = await addUp(
    projects.map((project) => ({
      ...project,
      amount: Number(
        sums.find((sum) => sum.projectId === project.id)?._sum.size ?? 0,
      ),
    })),
  );
  for (const { amount, entitlements, subject } of held) {
    const included = metricAllowance(entitlements.context, "blob_storage_size");
    if (included === null || amount <= Number(included)) continue;
    // Without paid usage nothing more can be uploaded, so nothing is owed.
    await billHeldExtra({
      subject,
      entitlements,
      metric: "blob_extra_storage_mb_hours",
      quantity: (amount - Number(included)) / MEGABYTE,
      key: `${entitlements.scopeKey}:${hour.toISOString()}`,
    });
  }
}

interface ActiveApp {
  id: string;
  owner_account: string;
  project_id: string | null;
  active: number;
}

const activeSince = (since: Date) =>
  authAdmin<{ data: ActiveApp[] }>("/active-users", {
    actor: "billing",
    query: { since: since.toISOString() },
  }).then(({ data }) => data);

const asRows = (apps: ActiveApp[]) =>
  apps.map((app) => ({
    id: app.project_id,
    ownerId: app.owner_account,
    amount: app.active,
  }));

/**
 * Bill each person past an account's plan once a billing period, or tell an
 * account without paid usage. Nobody is ever kept from signing in.
 */
async function billActiveUsers(now: Date) {
  if (!authServiceConfigured()) return;
  // A cheap look first: hardly any account is near its limit.
  const recent = await activeSince(new Date(now.getTime() - LONGEST_PERIOD_MS));
  const near = (await addUp(asRows(recent))).filter(
    ({ amount, entitlements }) => {
      const limit = resourceLimit(entitlements.context, "auth_active_users");
      return limit !== null && amount > limit;
    },
  );
  for (const { entitlements, subject } of near) {
    const { context, currentPeriodStart, scopeKey } = entitlements;
    const limit = resourceLimit(context, "auth_active_users") ?? 0;
    const exact = (
      await addUp(asRows(await activeSince(currentPeriodStart)))
    ).find((held) => held.entitlements.scopeKey === scopeKey);
    const extra = (exact?.amount ?? 0) - limit;
    if (extra <= 0) continue;
    const billed = await prisma.usageEvent.aggregate({
      where: {
        billingScopeKey: scopeKey,
        metric: "auth_extra_active_users",
        occurredAt: { gte: currentPeriodStart },
      },
      _sum: { quantity: true },
    });
    const period = `${scopeKey}:${currentPeriodStart.toISOString()}`;
    const paid = await billHeldExtra({
      subject,
      entitlements,
      metric: "auth_extra_active_users",
      quantity: extra - Number(billed._sum.quantity ?? 0),
      key: `${period}:${extra}`,
    });
    if (!paid) await warnAboutUsers(subject.ownerId, limit, currentPeriodStart);
  }
}

async function warnAboutUsers(userId: string, limit: number, since: Date) {
  const title = "Auth is past your plan's monthly users";
  const told = await prisma.notification.findFirst({
    where: { userId, title, createdAt: { gte: since } },
    select: { id: true },
  });
  if (told) return;
  await createNotification({
    userId,
    type: "warning",
    title,
    message: `More than ${limit.toLocaleString("en")} people used your apps this month. Everyone can still sign in. Turn on paid usage in Billing, or move to a bigger plan.`,
  });
}

interface AppEmails {
  id: string;
  owner_account: string;
  project_id: string | null;
  sent: number;
  paused: boolean;
}

const emailsSince = (since: Date) =>
  authAdmin<{ data: AppEmails[] }>("/emails-sent", {
    actor: "billing",
    query: { since: since.toISOString() },
  }).then(({ data }) => data);

const setPaused = (appId: string, paused: boolean) =>
  authAdmin<unknown>(`/apps/${appId}/settings`, {
    actor: "billing",
    body: { limits: { sign_in_emails_paused: paused } },
    method: "PATCH",
  });

/**
 * Auth's emails past an account's plan: billed when it pays for usage,
 * otherwise sign-in codes and links pause until the next period. Passwords,
 * passkeys and Google or GitHub keep working.
 */
async function limitAuthEmails(now: Date) {
  if (!authServiceConfigured()) return;
  const recent = await emailsSince(new Date(now.getTime() - LONGEST_PERIOD_MS));
  const byAccount = new Map<
    string,
    { entitlements: BillingEntitlements; apps: AppEmails[] }
  >();
  for (const app of recent) {
    const entitlements = await resolveBillingEntitlements(
      app.owner_account,
      app.project_id,
    );
    const account = byAccount.get(entitlements.scopeKey);
    if (account) account.apps.push(app);
    else byAccount.set(entitlements.scopeKey, { entitlements, apps: [app] });
  }
  for (const { apps, entitlements } of byAccount.values()) {
    const { context, currentPeriodStart, scopeKey } = entitlements;
    const limit = context.isLimitExempt
      ? null
      : resourceLimit(context, "auth_emails");
    const near =
      limit !== null && apps.reduce((sum, app) => sum + app.sent, 0) > limit;
    const paused = apps.filter((app) => app.paused);
    if (!near && !paused.length) continue;
    const ids = new Set(apps.map((app) => app.id));
    const sent = (await emailsSince(currentPeriodStart))
      .filter((app) => ids.has(app.id))
      .reduce((sum, app) => sum + app.sent, 0);
    const extra = limit === null ? 0 : sent - limit;
    let pause = extra > 0 && !context.overagesEnabled;
    if (extra > 0 && !pause) {
      const billed = await prisma.usageEvent.aggregate({
        where: {
          billingScopeKey: scopeKey,
          metric: "auth_extra_emails",
          occurredAt: { gte: currentPeriodStart },
        },
        _sum: { quantity: true },
      });
      const owed = Math.floor(extra / 10) - Number(billed._sum.quantity ?? 0);
      const period = `${scopeKey}:${currentPeriodStart.toISOString()}`;
      pause = !(await billHeldExtra({
        subject: {
          id: apps[0]?.project_id ?? null,
          ownerId: apps[0]?.owner_account ?? "",
        },
        entitlements,
        metric: "auth_extra_emails",
        quantity: owed,
        key: `${period}:${extra}`,
      }));
    }
    for (const app of apps) {
      if (app.paused !== pause) await setPaused(app.id, pause);
    }
    if (pause && apps[0] && !paused.length) {
      await warnAboutEmails(apps[0].owner_account, limit ?? 0);
    }
  }
}

async function warnAboutEmails(userId: string, limit: number) {
  await createNotification({
    userId,
    type: "warning",
    title: "Auth sign-in emails are paused",
    message: `Your apps sent their plan's ${limit.toLocaleString("en")} emails this month, so sign-in codes and links are paused until the next one. Passwords, passkeys and Google or GitHub still work; an app that only signs people in by email can't until then. Turn on paid usage in Billing to send more.`,
  });
}

/**
 * Hiding "Secured by Multivrs" comes with paid plans, so an account that
 * stops paying gets it back on its sign-in pages.
 */
async function restoreBadges() {
  if (!authServiceConfigured()) return;
  const { data } = await authAdmin<{
    data: { id: string; owner_account: string; project_id: string | null }[];
  }>("/hidden-badges", { actor: "billing" });
  for (const app of data) {
    const { context } = await resolveBillingEntitlements(
      app.owner_account,
      app.project_id,
    );
    if (context.isLimitExempt || context.plan !== "hobby") continue;
    await authAdmin<unknown>(`/apps/${app.id}/settings`, {
      actor: "billing",
      body: { branding: { hide_badge: false } },
      method: "PATCH",
    });
  }
}

/** Files and people held past each account's plan. Runs hourly. */
export async function billHeldUsage(now = new Date()) {
  const failed: string[] = [];
  for (const [name, step] of [
    ["uploads", settleUploads],
    ["files", billFiles],
    ["auth_users", billActiveUsers],
    ["auth_badges", restoreBadges],
    ["auth_emails", limitAuthEmails],
  ] as const) {
    try {
      await step(now);
    } catch (error) {
      failed.push(name);
      logWarning(`billing.held.${name}_failed`, error);
    }
  }
  return { failed };
}
