"use client";

import { usePathname } from "next/navigation";
import { isPlatformProjectSection } from "@/features/dashboard/lib/project-platform-sections";
import { MailPageSkeleton } from "@/features/mail/MailPageSkeleton";
import { ProjectSectionPickerSkeleton } from "./ProjectSectionPicker";
import { AnalyticsSectionSkeleton } from "./skeletons/AnalyticsSectionSkeleton";
import { CdnSectionSkeleton } from "./skeletons/CdnSectionSkeleton";
import {
  DatabaseAreaSkeleton,
  DeploymentsSectionSkeleton,
  DomainsSectionSkeleton,
  SandboxesSectionSkeleton,
  WorkflowsSectionSkeleton,
} from "./skeletons/DataSectionSkeletons";
import { EnvironmentSectionSkeleton } from "./skeletons/EnvironmentSectionSkeleton";
import { FirewallSectionSkeleton } from "./skeletons/FirewallSectionSkeleton";
import { IntegrationsSectionSkeleton } from "./skeletons/IntegrationsSectionSkeleton";
import { LogsSectionSkeleton } from "./skeletons/LogsSectionSkeleton";
import { ObservabilitySectionSkeleton } from "./skeletons/ObservabilitySectionSkeleton";
import { ProjectsSectionSkeleton } from "./skeletons/ProjectsSectionSkeleton";
import { ProjectPickerSkeleton } from "./skeletons/SectionSkeletonParts";
import { SettingsSectionSkeleton } from "./skeletons/SettingsSectionSkeleton";
import { SpeedInsightsSectionSkeleton } from "./skeletons/SpeedInsightsSectionSkeleton";
import { TemplatesSectionSkeleton } from "./skeletons/TemplatesSectionSkeleton";

export function DashboardSectionSkeleton({
  requestedScope,
  requestedSection,
}: {
  requestedScope?: string;
  requestedSection?: string;
} = {}) {
  const segments = usePathname().split("/").filter(Boolean);
  const section = requestedSection ?? segments[segments.length - 1];
  const scope = requestedScope ?? segments[segments.length - 2];

  if (section === "projects") return <ProjectsSectionSkeleton />;
  if (section === "emails" || section === "email") return <MailPageSkeleton />;
  if (section === "settings")
    return <SettingsSectionSkeleton account={scope === "~"} />;
  if (section === "database")
    return <DatabaseAreaSkeleton inProject={scope !== "~"} />;
  if (section === "deployments") return <DeploymentsSectionSkeleton />;
  if (section === "domains") return <DomainsSectionSkeleton />;
  if (section === "templates") return <TemplatesSectionSkeleton />;
  if (section === "logs") return <LogsSectionSkeleton />;
  // Platform sections ask you to pick a project at the workspace scope.
  if (scope === "~" && section && isPlatformProjectSection(section)) {
    const title = sectionTitle(section);
    return <ProjectSectionPickerSkeleton section={section} title={title} />;
  }
  if (section === "analytics") return <AnalyticsSectionSkeleton />;
  if (section === "speed-insights") return <SpeedInsightsSectionSkeleton />;
  if (section === "observability") return <ObservabilitySectionSkeleton />;
  if (section === "firewall") return <FirewallSectionSkeleton />;
  if (section === "cdn") return <CdnSectionSkeleton />;
  if (section === "environment-variables")
    return <EnvironmentSectionSkeleton />;
  if (section === "integrations") return <IntegrationsSectionSkeleton />;
  if (section === "sandboxes") return <SandboxesSectionSkeleton />;
  if (section === "workflows") return <WorkflowsSectionSkeleton />;
  return <ProjectPickerSkeleton />;
}

function sectionTitle(section: string): string {
  if (section === "speed-insights") return "Speed Insights";
  if (section === "cdn") return "CDN";
  return section.charAt(0).toUpperCase() + section.slice(1);
}
