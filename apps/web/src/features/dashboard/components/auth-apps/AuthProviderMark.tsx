import { GitHubIcon, GoogleIcon } from "@/components/auth/oauth-buttons";
import type { AuthProvider } from "@/features/dashboard/types/auth-app.types";

export const AUTH_PROVIDER_LABEL: Record<AuthProvider, string> = {
  github: "GitHub",
  google: "Google",
};

export function AuthProviderMark({ provider }: { provider: AuthProvider }) {
  return provider === "google" ? <GoogleIcon /> : <GitHubIcon />;
}
