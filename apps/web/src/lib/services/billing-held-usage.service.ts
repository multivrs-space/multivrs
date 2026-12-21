import "server-only";
import { ConflictError } from "@multivrs/error-utils";
import type { BillingEntitlements } from "@/lib/services/billing-entitlement.service";
import { recordUsageEvent } from "@/lib/services/usage-event.service";

/**
 * Bill an account for what it holds past its plan: storage, databases,
 * people. `key` names what's billed, once. False when the account hasn't
 * agreed to pay for any, or has reached its own spending limit.
 */
export async function billHeldExtra(input: {
  subject: { id: string | null; ownerId: string };
  entitlements: BillingEntitlements;
  metric: string;
  quantity: number;
  key: string;
}): Promise<boolean> {
  const { entitlements, key, metric, quantity, subject } = input;
  if (quantity <= 0 || entitlements.context.isLimitExempt) return true;
  if (!entitlements.context.overagesEnabled) return false;
  try {
    await recordUsageEvent(
      subject.ownerId,
      subject.id,
      metric,
      Math.ceil(quantity),
      undefined,
      { idempotencyKey: `${metric}:${key}` },
    );
    return true;
  } catch (error) {
    if (error instanceof ConflictError) return false;
    throw error;
  }
}
