import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { AuthAppsPage } from "@/features/dashboard/components/auth-apps/AuthAppsPage";
import { DeploymentsPage } from "@/features/dashboard/components/DeploymentsPage";
import { DomainsPage } from "@/features/dashboard/components/DomainsPage";
import { DatabaseAreaPage } from "@/features/dashboard/components/database-area/DatabaseAreaPage";
import { ProjectDatabaseArea } from "@/features/dashboard/components/database-area/ProjectDatabaseArea";
import { DatabasesPage } from "@/features/dashboard/components/databases/DatabasesPage";
import { LogsSection } from "@/features/dashboard/components/logs/LogsSection";
import {
  isObserveSection,
  ObserveSection,
} from "@/features/dashboard/components/observe/ObserveSection";
import { ObserveTabs } from "@/features/dashboard/components/observe/ObserveTabs";
import { PlatformSectionStream } from "@/features/dashboard/components/PlatformSectionStream";
import { ProjectSettingsPage } from "@/features/dashboard/components/ProjectSettingsPage";
import { ProjectsSection } from "@/features/dashboard/components/ProjectsSection";
import { RealtimePage } from "@/features/dashboard/components/realtime/RealtimePage";
import { SectionPlaceholder } from "@/features/dashboard/components/SectionPlaceholder";
import { StoragePage } from "@/features/dashboard/components/storage/StoragePage";
import { TeamSettingsPage } from "@/features/dashboard/components/TeamSettingsPage";
import { TemplatesDashboard } from "@/features/dashboard/components/TemplatesDashboard";
import { DATABASE_AREA_SLUG } from "@/features/dashboard/constants/database-area";
import { ALL_PROJECTS_SCOPE } from "@/features/dashboard/constants/navigation";
import {
  canonicalSectionSlug,
  getSectionMeta,
} from "@/features/dashboard/constants/sections";
import { isPlatformProjectSection } from "@/features/dashboard/lib/project-platform-sections";
import type { AnalyticsRange } from "@/features/dashboard/types/analytics.types";
import { getServerSession } from "@/lib/auth/session";
import { authServiceConfigured } from "@/lib/auth-apps/admin-client";
import {
  databaseLocationOptions,
  databaseServerConfigured,
} from "@/lib/databases/servers";
import { ensureAccountTeam } from "@/lib/services/account-team.service";
import { dashboardAuthApps } from "@/lib/services/auth-app.service";
import { getBillingOverview } from "@/lib/services/billing-overview.service";
import {
  dashboardDeployments,
  newDeploymentOptions,
} from "@/lib/services/dashboard-deployments.service";
import { getScopedProject } from "@/lib/services/dashboard-scope.service";
import { databaseArea } from "@/lib/services/database-area.service";
import {
  dashboardDomains,
  domainProjectOptions,
} from "@/lib/services/domain.service";
import { getProject } from "@/lib/services/project.service";
import { dashboardDatabases } from "@/lib/services/project-database.service";
import { accountDatabaseUsage } from "@/lib/services/project-database-plan.service";
import { realtimeConfigured } from "@/lib/services/realtime.service";
import {
  getSellerTemplates,
  getTemplateCategories,
  getTemplateStacks,
} from "@/sanity/lib/template.service";

/**
 * Section pages, e.g. /c-tech/~/cdn (all projects) or
 * /c-tech/kontinue-ai/cdn (one project). `scope` is `~` or a project slug.
 */
export default async function SectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; scope: string; section: string }>;
  searchParams: Promise<{ compose?: string; range?: string; view?: string }>;
}) {
  const { username, scope, section: requestedSection } = await params;
  const section = canonicalSectionSlug(requestedSection);
  const meta = getSectionMeta(section);
  if (!meta) {
    notFound();
  }

  if (section === "projects") {
    if (scope !== ALL_PROJECTS_SCOPE)
      redirect(`/${username}/${ALL_PROJECTS_SCOPE}/projects`);
    const { view } = await searchParams;
    return (
      <ProjectsSection
        initialView={view === "usage" ? "usage" : "projects"}
        username={username}
      />
    );
  }

  if (section === "deployments") {
    const session = await getServerSession();
    if (!session) notFound();
    const projectSlug = scope === ALL_PROJECTS_SCOPE ? undefined : scope;
    const deployments = dashboardDeployments(
      session.user.id,
      username,
      projectSlug,
    );
    const newDeployment = projectSlug
      ? newDeploymentOptions(session.user.id, username, projectSlug).catch(
          () => null,
        )
      : undefined;
    return (
      <DeploymentsPage
        deployments={deployments}
        newDeployment={newDeployment}
      />
    );
  }

  if (section === "logs")
    return <LogsSection scope={scope} username={username} />;

  if (isObserveSection(section)) {
    const { range } = await searchParams;
    return (
      <ObserveTabs scope={scope} section={section} username={username}>
        <ObserveSection
          range={range === "24h" || range === "30d" ? range : "7d"}
          scope={scope}
          section={section}
          username={username}
        />
      </ObserveTabs>
    );
  }

  // Traces sit under Performance; the view itself is Monitoring's traces view.
  if (section === "traces") {
    return (
      <ObserveTabs scope={scope} section={section} username={username}>
        <PlatformSectionStream
          analyticsRange="24h"
          meta={meta}
          requestedView="traces"
          scope={scope}
          section="observability"
          username={username}
        />
      </ObserveTabs>
    );
  }

  if (section === "settings" && scope === ALL_PROJECTS_SCOPE) {
    const session = await getServerSession();
    if (!session) notFound();
    const [billing, team] = await Promise.all([
      getBillingOverview(session.user.id),
      ensureAccountTeam(session.user.id),
    ]);
    return (
      <TeamSettingsPage
        initialTeam={team}
        billing={billing}
        username={username}
      />
    );
  }

  if (section === "settings") {
    const session = await getServerSession();
    if (!session) notFound();
    const scopedProject = await getScopedProject(
      session.user.id,
      username,
      scope,
    );
    const project = await getProject(session.user.id, scopedProject.id);
    return (
      <ProjectSettingsPage
        key={project.id}
        project={project}
        username={username}
      />
    );
  }

  if (section === "domains") {
    const session = await getServerSession();
    if (!session) notFound();
    const projectSlug = scope === ALL_PROJECTS_SCOPE ? undefined : scope;
    const [domains, projects] = await Promise.all([
      dashboardDomains(session.user.id, username, projectSlug),
      domainProjectOptions(session.user.id, username, projectSlug),
    ]);
    return (
      <DomainsPage
        domains={domains}
        projects={projects}
        teamSlug={username}
        scope={scope}
      />
    );
  }

  if (section === DATABASE_AREA_SLUG) {
    const session = await getServerSession();
    if (!session) notFound();
    const inProject = scope !== ALL_PROJECTS_SCOPE;
    const area = await databaseArea(
      session.user.id,
      username,
      inProject ? scope : undefined,
    );
    if (!area) notFound();
    if (!inProject) return <DatabaseAreaPage area={area} teamSlug={username} />;
    const [project] = area.projects;
    if (!project) notFound();
    return <ProjectDatabaseArea project={project} teamSlug={username} />;
  }

  if (section === "databases") {
    const session = await getServerSession();
    if (!session) notFound();
    const projectSlug = scope === ALL_PROJECTS_SCOPE ? undefined : scope;
    const [databases, projects, usage] = await Promise.all([
      dashboardDatabases(session.user.id, username, projectSlug),
      domainProjectOptions(session.user.id, username, projectSlug),
      accountDatabaseUsage(username),
    ]);
    return (
      <DatabasesPage
        configured={databaseServerConfigured(usage.plan)}
        locations={databaseLocationOptions(usage.plan)}
        databases={databases}
        usage={usage}
        projects={projects}
        scope={scope}
        teamSlug={username}
      />
    );
  }

  if (section === "storage" || section === "realtime") {
    const session = await getServerSession();
    if (!session) notFound();
    const projects = await domainProjectOptions(
      session.user.id,
      username,
      scope === ALL_PROJECTS_SCOPE ? undefined : scope,
    );
    const page = { projects, scope };
    return section === "storage" ? (
      <StoragePage {...page} configured={Boolean(process.env.R2_ENDPOINT)} />
    ) : (
      <RealtimePage {...page} configured={realtimeConfigured()} />
    );
  }

  if (section === "auth") {
    const session = await getServerSession();
    if (!session) notFound();
    const projectSlug = scope === ALL_PROJECTS_SCOPE ? undefined : scope;
    const [apps, projects] = await Promise.all([
      // Keep the Auth list up if the service call fails.
      dashboardAuthApps(session.user.id, username, projectSlug).catch(
        (error: unknown) => {
          console.error("[auth] dashboardAuthApps", error);
          return null;
        },
      ),
      domainProjectOptions(session.user.id, username, projectSlug),
    ]);
    return (
      <AuthAppsPage
        apps={apps ?? []}
        configured={authServiceConfigured()}
        projects={projects}
        scope={scope}
        teamSlug={username}
        unavailable={apps === null}
      />
    );
  }

  if (section === "templates") {
    await connection();
    const session = await getServerSession();
    if (!session) notFound();
    const [categories, stacks, templates] = await Promise.all([
      getTemplateCategories(),
      getTemplateStacks(),
      getSellerTemplates(session.user.id),
    ]);
    return (
      <TemplatesDashboard
        categories={categories}
        stacks={stacks}
        templates={templates}
      />
    );
  }

  if (isPlatformProjectSection(section)) {
    const mailSearch = await searchParams;
    return (
      <ObserveTabs scope={scope} section={section} username={username}>
        <PlatformSectionStream
          compose={mailSearch.compose}
          analyticsRange={parseAnalyticsRange(mailSearch.range)}
          meta={meta}
          requestedView={mailSearch.view}
          scope={scope}
          section={section}
          username={username}
        />
      </ObserveTabs>
    );
  }

  const scopeLabel = scope === ALL_PROJECTS_SCOPE ? "All Projects" : scope;

  return (
    <SectionPlaceholder
      title={meta.title}
      description={meta.description}
      scopeLabel={scopeLabel}
    />
  );
}

function parseAnalyticsRange(value: string | undefined): AnalyticsRange {
  return value === "7d" || value === "30d" ? value : "24h";
}
