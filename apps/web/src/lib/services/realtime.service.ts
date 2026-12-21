import "server-only";
import { createHmac } from "node:crypto";
import { ConfigurationError, ConflictError } from "@multivrs/error-utils";
import type { z } from "zod";
import type {
  RealtimeAccess,
  RealtimeUsage,
} from "@/features/dashboard/types/realtime.types";
import {
  metricAllowance,
  resourceLimit,
} from "@/lib/payments/billing-calculation";
import { prisma } from "@/lib/prisma";
import type { realtimeTokenSchema } from "@/lib/schemas/storage.schemas";
import { resolveBillingEntitlements } from "@/lib/services/billing-entitlement.service";
import type { ProjectActor } from "@/lib/services/project-key.service";

/** Where browsers connect. The edge worker answers there for every project. */
const REALTIME_URL = "wss://realtime.multivrs.app/_multivrs/realtime";
const UNLIMITED_CONNECTIONS = 10_000;

export function realtimeConfigured(): boolean {
  return Boolean(process.env.MULTIVRS_REALTIME_SECRET);
}

/**
 * A pass to a project's channels, signed here and checked at the edge
 * without asking us: who, which channels, and until when.
 */
export async function realtimeToken(
  { ownerId, projectId }: ProjectActor,
  input: z.infer<typeof realtimeTokenSchema>,
): Promise<RealtimeAccess> {
  const secret = process.env.MULTIVRS_REALTIME_SECRET;
  if (!secret) throw new ConfigurationError("Realtime isn't set up here");
  const [{ context }, project] = await Promise.all([
    resolveBillingEntitlements(ownerId, projectId),
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { realtimeBlockedUntil: true },
    }),
  ]);
  const blocked = project.realtimeBlockedUntil;
  if (blocked && blocked > new Date() && !context.overagesEnabled) {
    throw new ConflictError(
      "This project used its realtime messages for the month. Turn on paid usage in Billing, or wait for the next one.",
    );
  }
  const expires = Math.floor(Date.now() / 1000) + input.expiresIn;
  const claims = {
    project: projectId,
    user: input.user,
    listen: [...new Set([...input.listen, ...input.send])],
    send: input.send,
    expires,
    connections:
      resourceLimit(context, "realtime_connections") ?? UNLIMITED_CONNECTIONS,
  };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(body)
    .digest("base64url");
  return {
    url: process.env.MULTIVRS_REALTIME_URL || REALTIME_URL,
    token: `${body}.${signature}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

/** Messages this billing period, against what the plan includes. */
export async function realtimeUsage(
  actor: ProjectActor,
): Promise<RealtimeUsage> {
  const { context, currentPeriodEnd, currentPeriodStart, scopeKey } =
    await resolveBillingEntitlements(actor.ownerId, actor.projectId);
  const used = await prisma.usageEvent.aggregate({
    where: {
      billingScopeKey: scopeKey,
      metric: "realtime_messages",
      occurredAt: { gte: currentPeriodStart, lt: currentPeriodEnd },
    },
    _sum: { quantity: true },
  });
  const included = metricAllowance(context, "realtime_messages");
  return {
    messages: Number(used._sum.quantity ?? 0),
    includedMessages: included === null ? null : Number(included),
    paysForExtra: context.overagesEnabled && context.plan !== "hobby",
    connections: resourceLimit(context, "realtime_connections"),
  };
}
