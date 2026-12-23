import { authProviderName } from "@/features/dashboard/components/auth-apps/AuthProviderMark";
import type { AuthLogEntry } from "@/features/dashboard/types/auth-app.types";

const LABELS: Record<string, string> = {
  "app.created": "App created",
  "app.updated": "App details changed",
  "domain.changed": "Sign-in domain changed",
  "email.changed": "Email changed",
  "email.verified": "Email verified",
  "hook.failed": "Your server didn't answer a check",
  "hook.refused": "Your server said no",
  "hook.removed": "Check with your server removed",
  "hook.saved": "Check with your server saved",
  "hook.secret_replaced": "Secret of a check replaced",
  "hook.secret_shown": "Secret of a check viewed",
  "identity.linked": "Sign-in method connected",
  "identity.unlinked": "Sign-in method disconnected",
  "invitation.removed": "Taken off the list",
  "invitation.sent": "Invitation sent",
  "key.created": "Secret key created",
  "key.revoked": "Secret key revoked",
  "log_stream.removed": "Log export stopped",
  "log_stream.saved": "Log export saved",
  "log_stream.secret_shown": "Log export secret viewed",
  "logs.downloaded": "Log downloaded",
  "organization.created": "Organization made",
  "organization.deleted": "Organization deleted",
  "organization.domain_added": "Email domain added to an organization",
  "organization.domain_removed": "Email domain taken from an organization",
  "organization.domain_verified": "Email domain verified",
  "organization.invited": "Invited to an organization",
  "organization.joined": "Joined an organization",
  "organization.left": "Left an organization",
  "organization.member_added": "Added to an organization",
  "organization.member_removed": "Taken out of an organization",
  "organization.role_changed": "Role changed in an organization",
  "organization.team_created": "Team made",
  "organization.team_deleted": "Team deleted",
  "organization.team_joined": "Added to a team",
  "organization.team_left": "Taken out of a team",
  "organization.uninvited": "Organization invitation taken back",
  "organization.updated": "Organization changed",
  "passkey.added": "Passkey added",
  "passkey.removed": "Passkey removed",
  "password.changed": "Password changed",
  "password.reset": "Password reset",
  "provider.removed": "Provider credentials removed",
  "provider.saved": "Provider credentials saved",
  "sender.removed": "Mail server removed",
  "sender.saved": "Mail server saved",
  "session.created": "Signed in",
  "session.revoked": "Signed out",
  "session.revoked_all": "Signed out everywhere",
  "settings.copied": "Settings copied from the other environment",
  "settings.updated": "Settings changed",
  "sign_in.failed": "Sign-in failed",
  "sign_in_token.made": "Sign-in link made",
  "signing_key.rotated": "Signing key rotated",
  "token.issued": "Sent back to your app",
  "two_factor.new_codes": "New backup codes made",
  "two_factor.off": "Two-factor turned off",
  "two_factor.on": "Two-factor turned on",
  "two_factor.reset": "Two-factor reset",
  "user.acted_as": "Signed in as by your team",
  "user.banned": "User banned",
  "user.created": "Signed up",
  "user.deleted": "User deleted",
  "user.guest_became": "A guest made an account",
  "user.unbanned": "User unbanned",
  "users.imported": "Users imported",
  "username.changed": "Username changed",
  "waitlist.joined": "Joined the waitlist",
  "webhook.added": "Webhook added",
  "webhook.removed": "Webhook removed",
  "webhook.secret_replaced": "Webhook secret replaced",
  "webhook.secret_shown": "Webhook secret viewed",
  "webhook.updated": "Webhook changed",
};

const SETTING_LABELS: Record<string, string> = {
  allowed_redirect_urls: "redirect URLs",
  bot_protection: "bot protection",
  branding: "branding",
  claims: "token claims",
  email_link_same_browser: "email links",
  emails: "emails",
  legal: "terms and privacy",
  methods: "sign-in methods",
  organizations: "organizations",
  pages: "your pages",
  password: "password rules",
  require_email_verification: "email verification",
  restrictions: "who can join",
  session: "session length",
  token_templates: "tokens for other services",
  two_factor: "two-factor",
  wording: "wording",
};

export function authLogLabel(action: string): string {
  return LABELS[action] ?? action;
}

export function authLogTone(action: string): "bad" | "warn" | "plain" {
  if (action === "sign_in.failed" || action === "hook.failed") return "bad";
  return action === "user.banned" ||
    action === "user.acted_as" ||
    action === "user.deleted" ||
    action === "key.revoked" ||
    action === "two_factor.off" ||
    action === "two_factor.reset"
    ? "warn"
    : "plain";
}

export function authMethodLabel(method: string): string {
  if (method === "password") return "Password";
  if (method === "email_code") return "Email code";
  if (method === "email_link") return "Email link";
  if (method === "email_verification") return "Verified email";
  if (method === "passkey") return "Passkey";
  if (method === "guest") return "Guest";
  if (method === "sign_in_token") return "Sign-in link";
  if (method === "acting") return "Signed in as them";
  if (method === "two_factor") return "Second step";
  return authProviderName(method);
}

/** The part worth reading from an entry's data, in words. */
export function authLogDetail({ data }: AuthLogEntry): string | null {
  const parts: string[] = [];
  const method = data.method ?? data.provider;
  if (typeof method === "string") parts.push(authMethodLabel(method));
  if (data.second === "authenticator") parts.push("with two-factor");
  if (data.second === "backup_code") parts.push("with a backup code");
  if (typeof data.from === "string" && typeof data.to === "string") {
    parts.push(`was ${data.from}`);
  }
  if (typeof data.actor === "string") parts.push(data.actor);
  if (typeof data.name === "string") parts.push(data.name);
  if (typeof data.team === "string") parts.push(data.team);
  if (data.kind === "sign_up") parts.push("signing up");
  if (data.kind === "sign_in") parts.push("signing in");
  if (typeof data.error === "string") parts.push(data.error);
  if (typeof data.created === "number") {
    parts.push(`${data.created} brought over`);
    if (typeof data.skipped === "number" && data.skipped)
      parts.push(`${data.skipped} left out`);
  }
  if (typeof data.domain === "string") parts.push(data.domain);
  if (typeof data.url === "string") parts.push(data.url);
  if (typeof data.hint === "string") parts.push(`ending ${data.hint}`);
  if (Array.isArray(data.changed)) {
    parts.push(
      data.changed
        .map((key) => SETTING_LABELS[String(key)] ?? String(key))
        .join(", "),
    );
  }
  if (typeof data.count === "number") {
    parts.push(`${data.count} ${data.count === 1 ? "session" : "sessions"}`);
  }
  return parts.length ? parts.join(" · ") : null;
}

/** "Chrome on macOS" from a user agent; enough to recognise a device. */
export function deviceLabel(agent: string | null): string {
  if (!agent) return "Unknown device";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : null;
  const system = /iPhone|iPad/.test(agent)
    ? "iOS"
    : /Android/.test(agent)
      ? "Android"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}
