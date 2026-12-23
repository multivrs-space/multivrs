import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import type { AuthView } from "@/features/dashboard/constants/auth-navigation";
import {
  AUTH_DEVELOPMENT_USERS,
  type AuthAppDetail,
} from "@/features/dashboard/types/auth-app.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { AuthAccess } from "./AuthAccess";
import { AuthAppSettingsView } from "./AuthAppSettingsView";
import { AuthBranding } from "./AuthBranding";
import { AuthConnect } from "./AuthConnect";
import { AuthEmails } from "./AuthEmails";
import { AuthEnvironmentSwitch } from "./AuthEnvironmentSwitch";
import { AuthHooks } from "./AuthHooks";
import { AuthInvitations } from "./AuthInvitations";
import { AuthLanguages } from "./AuthLanguages";
import { AuthLogs } from "./AuthLogs";
import { AuthMethods } from "./AuthMethods";
import { AuthOrganizations } from "./AuthOrganizations";
import { AuthOverview } from "./AuthOverview";
import { AuthSessions } from "./AuthSessions";
import { AuthUsers } from "./AuthUsers";
import { AuthWebhooks } from "./AuthWebhooks";

const DESCRIPTIONS: Record<AuthView, string> = {
  overview: "Who is signing up and signing in, and whether it's working.",
  users: "Everyone with an account in this app.",
  organizations:
    "Teams, companies or workspaces your users belong to, and their roles there.",
  invitations: "Who you've let in by name, and who is asking to join.",
  methods: "How people prove who they are.",
  access: "Who is allowed to create an account.",
  branding: "How signing in looks, in your app and on your live page.",
  emails: "What your emails say, and where they come from.",
  languages: "Sign-in in your visitors' own language, and in your own words.",
  connect: "What your code needs to use this app.",
  sessions: "How long people stay signed in, and what their tokens say.",
  webhooks:
    "Tell your server when someone joins, changes or leaves, or ask it first.",
  logs: "Every sign-in, failure and change, newest first.",
  settings: "Its name, its project, and deleting it.",
};

/** One Auth app: the view the side panel picked. */
export function AuthAppDetailPage({
  app,
  view,
  backHref,
  projects,
}: {
  app: AuthAppDetail;
  view: AuthView;
  backHref: string;
  /** Projects it can be linked to; only loaded for Settings. */
  projects: DomainProjectOption[];
}) {
  const href = `${backHref}/${app.id}`;
  return (
    // Each environment starts fresh: nothing typed on one stays on the other.
    <PageBody key={app.id}>
      <DashboardPageHeader
        actions={<AuthEnvironmentSwitch app={app} appsHref={backHref} />}
        description={DESCRIPTIONS[view]}
        eyebrow={`${app.project?.name ?? "No project"} · Auth`}
        title={app.name}
      />
      {app.environment === "development" ? (
        <p className="rounded-tile border border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-[12.5px] text-amber-800 dark:text-amber-200">
          You're in Development. Accounts made here are real but kept apart, for
          you to test with: up to {AUTH_DEVELOPMENT_USERS} people, and none of
          them exist in Production. When you deploy your app, give it the
          Production keys. For automated tests, sign in as{" "}
          <code className="font-geist-mono text-[11.5px]">
            you+multivrs_test@example.com
          </code>{" "}
          with the code{" "}
          <code className="font-geist-mono text-[11.5px]">424242</code>; no
          email is sent.
        </p>
      ) : null}
      {view === "users" ? (
        <AuthUsers app={app} />
      ) : view === "organizations" ? (
        <AuthOrganizations app={app} />
      ) : view === "invitations" ? (
        <AuthInvitations app={app} href={href} />
      ) : view === "methods" ? (
        <AuthMethods app={app} />
      ) : view === "access" ? (
        <AuthAccess app={app} href={href} />
      ) : view === "branding" ? (
        <AuthBranding app={app} />
      ) : view === "emails" ? (
        <AuthEmails app={app} />
      ) : view === "languages" ? (
        <AuthLanguages app={app} />
      ) : view === "connect" ? (
        <AuthConnect app={app} />
      ) : view === "sessions" ? (
        <AuthSessions app={app} />
      ) : view === "webhooks" ? (
        <>
          <AuthWebhooks app={app} />
          {app.canEdit ? <AuthHooks appId={app.id} /> : null}
        </>
      ) : view === "logs" ? (
        <AuthLogs appId={app.id} canEdit={app.canEdit} />
      ) : view === "settings" ? (
        <AuthAppSettingsView
          app={app}
          backHref={backHref}
          projects={projects}
        />
      ) : (
        <AuthOverview app={app} href={href} />
      )}
    </PageBody>
  );
}
