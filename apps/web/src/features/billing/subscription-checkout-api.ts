import { z } from "zod";
import type { ModuleAddOnKey } from "@/lib/payments/billing.types";

const checkoutSchema = z.object({ checkoutUrl: z.url() });
const apiErrorSchema = z.object({
  error: z.object({ message: z.string().optional() }).optional(),
});

export async function startSubscriptionCheckout(options?: {
  organizationId?: string | null;
  returnSlug?: string | null;
  addOns?: ModuleAddOnKey[];
}): Promise<string> {
  const response = await fetch("/api/stripe/checkout/subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options ?? {}),
  });
  if (!response.ok) {
    const body: unknown = await response.json();
    const parsed = apiErrorSchema.safeParse(body);
    throw new Error(
      parsed.success
        ? (parsed.data.error?.message ?? "Unable to start checkout")
        : "Unable to start checkout",
    );
  }
  const body: unknown = await response.json();
  return checkoutSchema.parse(body).checkoutUrl;
}
