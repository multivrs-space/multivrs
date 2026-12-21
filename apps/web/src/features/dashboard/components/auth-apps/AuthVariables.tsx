import type { AuthEnvironmentKeys } from "@/features/dashboard/types/auth-app.types";
import { SecretKeyReveal } from "./SecretKeyReveal";

/** One environment's three variables, ready to paste. */
export function AuthVariables({ keys }: { keys: AuthEnvironmentKeys }) {
  return (
    <SecretKeyReveal
      value={[
        `MULTIVRS_AUTH_ISSUER=${keys.issuer}`,
        `MULTIVRS_AUTH_CLIENT_ID=${keys.id}`,
        `MULTIVRS_AUTH_SECRET_KEY=${keys.secretKey}`,
      ].join("\n")}
    />
  );
}
