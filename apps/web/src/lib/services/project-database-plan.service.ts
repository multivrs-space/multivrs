import "server-only";
import { ConflictError, ForbiddenError } from "@multivrs/error-utils";
import type { Prisma, ProjectDatabase } from "@prisma/client";
import type {
  AccountDatabaseUsage,
  DatabaseStorage,
} from "@/features/dashboard/types/database.types";
import {
  type DatabaseServerPlan,
  isFreeServer,
  ON_FREE_SERVER,
} from "@/lib/databases/servers";
import type { EntitlementContext } from "@/lib/payments/billing.types";
import { hasAddOn, resourceLimit } from "@/lib/payments/billing-calculation";
import { prisma } from "@/lib/prisma";
import {
  type BillingEntitlements,
  projectsInScope,
  resolveBillingEntitlements,
} from "@/lib/services/billing-entitlement.service";
import { accountOwnerIdForSlug } from "@/lib/services/dashboard-scope.service";

/** What a database is billed under: its project, or its account. */
export interface DatabaseSubject {
  id: string | null;
  ownerId: string;
}

export function billingSubjectOf(row: {
  ownerId: string;
  projectId: string | null;
}): DatabaseSubject {
  return { id: row.projectId, ownerId: row.ownerId };
}

export function databaseEntitlements(subject: DatabaseSubject) {
  return resolveBillingEntitlements(subject.ownerId, subject.id);
}

/**
 * The Database add-on gives the paid plan, which Enterprise and whitelisted
 * accounts have without buying it. Everyone else has the free databases.
 */
export function planOf(context: EntitlementContext): DatabaseServerPlan {
  return hasAddOn(context, "database") ? "paid" : "free";
}

export async function databasePlan(
  subject: DatabaseSubject,
): Promise<DatabaseServerPlan> {
  return planOf((await databaseEntitlements(subject)).context);
}

export const DATABASE_ADD_ON_REQUIRED =
  "This needs the Multivrs Database add-on. Turn it on in Billing.";

export async function assertDatabaseAddOn(subject: DatabaseSubject) {
  if ((await databasePlan(subject)) !== "paid") {
    throw new ForbiddenError(DATABASE_ADD_ON_REQUIRED);
  }
}

/** The free databases are the same on every plan that lacks the add-on. */
function freeLimit(
  context: EntitlementContext,
  resource: "databases" | "database_storage_mb",
) {
  return resourceLimit({ ...context, plan: "hobby" }, resource);
}

/**
 * The storage a database is held to, in bytes. It goes by where the database is, so a free one keeps its
 * limit until it's moved.
 */
export function storageLimitBytes(
  context: EntitlementContext,
  serverId: string,
): number | null {
  const megabytes = isFreeServer(serverId)
    ? freeLimit(context, "database_storage_mb")
    : resourceLimit(context, "database_storage_mb");
  return megabytes === null ? null : megabytes * 1024 * 1024;
}

/** Every database one subscription, or one account without one, pays for. */
function inBillingScope(scopeKey: string): Prisma.ProjectDatabaseWhereInput {
  const [kind, id = ""] = scopeKey.split(":");
  const inProjects = { project: projectsInScope(scopeKey) };
  return kind === "organization"
    ? inProjects
    : { OR: [{ ownerId: id, projectId: null }, inProjects] };
}

/** The databases that share a storage limit: Production and Development. */
export function storagePoolKey(
  row: Pick<ProjectDatabase, "id" | "productionId">,
): string {
  return row.productionId ?? row.id;
}

/** Space used against the limit, with this database's live size if known. */
export async function storageOf(
  row: ProjectDatabase,
  entitlements: BillingEntitlements,
  liveBytes?: number | null,
): Promise<DatabaseStorage> {
  const other = await prisma.projectDatabase.findFirst({
    where: row.productionId
      ? { id: row.productionId }
      : { productionId: row.id },
    select: { sizeBytes: true },
  });
  const measured = row.sizeBytes === null ? null : Number(row.sizeBytes);
  const usedBytes = liveBytes ?? measured;
  const free = isFreeServer(row.serverId);
  return {
    usedBytes,
    sharedBytes: (usedBytes ?? 0) + Number(other?.sizeBytes ?? 0),
    limitBytes: storageLimitBytes(entitlements.context, row.serverId),
    paysForExtra: !free && entitlements.context.overagesEnabled,
    readOnlyReason:
      row.readOnlyReason === null
        ? null
        : row.readOnlyReason === "add_on_off"
          ? "add_on"
          : row.readOnlyReason === "database_limit"
            ? "databases"
            : "storage",
  };
}

/** The most paid databases one account may have, however much it pays. */
const MAX_DATABASES = 50;

/** How many databases an account's plan includes, or null for any number. */
export function includedDatabases(
  context: EntitlementContext,
  plan: DatabaseServerPlan,
): number | null {
  return plan === "free"
    ? freeLimit(context, "databases")
    : resourceLimit(context, "databases");
}

/**
 * Refuse one database too many. Past what the add-on includes each is
 * billed, so it takes an account that agreed to paid usage.
 */
export async function assertDatabaseAllowed(
  subject: DatabaseSubject,
  plan: DatabaseServerPlan,
) {
  const { context, scopeKey } = await databaseEntitlements(subject);
  const included = includedDatabases(context, plan);
  if (included === null) return;
  const count = await prisma.projectDatabase.count({
    where: {
      AND: [
        inBillingScope(scopeKey),
        plan === "free" ? ON_FREE_SERVER : { NOT: ON_FREE_SERVER },
      ],
      productionId: null,
    },
  });
  if (count < included) return;
  if (plan === "free") {
    throw new ConflictError(
      `You have your ${included} free databases. Delete one, or turn on the Multivrs Database add-on in Billing for more.`,
    );
  }
  if (!context.overagesEnabled) {
    throw new ConflictError(
      `Your plan includes ${included} databases. Turn on paid usage in Billing to add more, for $5 a month each.`,
    );
  }
  if (count >= Math.max(MAX_DATABASES, included)) {
    throw new ConflictError("Contact us to have more databases than this.");
  }
}

/** An account's plan (by its URL slug) and what its databases use of it. */
export async function accountDatabaseUsage(
  username: string,
): Promise<AccountDatabaseUsage> {
  const ownerId = await accountOwnerIdForSlug(username);
  // A project resolves to whoever pays for it, a person or a team.
  const project = ownerId
    ? await prisma.project.findFirst({
        where: { ownerId },
        select: { id: true },
      })
    : null;
  const { context, scopeKey } = await databaseEntitlements({
    id: project?.id ?? null,
    ownerId: ownerId ?? "",
  });
  const plan = planOf(context);
  const databases = await prisma.projectDatabase.count({
    where: {
      AND: [
        inBillingScope(scopeKey),
        plan === "free" ? ON_FREE_SERVER : { NOT: ON_FREE_SERVER },
      ],
      productionId: null,
    },
  });
  return {
    plan,
    databases,
    includedDatabases: includedDatabases(context, plan),
    paysForExtra: context.overagesEnabled,
  };
}
