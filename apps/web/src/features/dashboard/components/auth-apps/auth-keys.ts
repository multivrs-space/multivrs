import type { AuthEnvironment } from "@/features/dashboard/types/auth-app.types";

/** How each environment's secret keys start, so they're easy to tell apart. */
export const AUTH_KEY_PREFIX: Record<AuthEnvironment, string> = {
  development: "sk_test_",
  production: "sk_live_",
};
