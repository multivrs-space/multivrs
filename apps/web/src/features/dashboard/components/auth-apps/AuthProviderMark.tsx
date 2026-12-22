import { GitHubIcon, GoogleIcon } from "@/components/auth/oauth-buttons";
import { LivePlugZap } from "@/components/icons/animated";
import type { AuthProviderSetup } from "@/features/dashboard/types/auth-app.types";

/** Ones whose name isn't their id with a capital. */
const NAMES: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  huggingface: "Hugging Face",
  line: "LINE",
  linkedin: "LinkedIn",
  paypal: "PayPal",
  tiktok: "TikTok",
};

/** A provider's name where only its id is at hand, as in the activity log. */
export function authProviderName(id: string): string {
  const name = id.replace(/^custom_/, "").replaceAll("-", " ");
  return NAMES[id] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

export function AuthProviderMark({
  provider: { id, icon, iconUrl },
}: {
  provider: Pick<AuthProviderSetup, "id" | "icon" | "iconUrl">;
}) {
  if (id === "google") return <GoogleIcon />;
  if (id === "github") return <GitHubIcon />;
  if (icon) {
    return (
      <svg aria-hidden="true" className="size-4" viewBox={icon.box}>
        <path d={icon.path} fill={icon.color ?? "currentColor"} />
      </svg>
    );
  }
  return iconUrl ? (
    // biome-ignore lint/performance/noImgElement: any address the person typed.
    <img alt="" className="size-4 object-contain" src={iconUrl} />
  ) : (
    <LivePlugZap className="size-4" />
  );
}
