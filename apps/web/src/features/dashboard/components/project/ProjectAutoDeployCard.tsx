"use client";

import type { ReactNode } from "react";
import { LiveGitBranch } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { useAutoDeploy } from "@/features/dashboard/components/project/useAutoDeploy";
import {
  SettingsBadge,
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AutoDeployState } from "@/lib/github/auto-deploy";

const DESCRIPTION =
  "Pushes to the default branch deploy to production. Other branches and pull requests get preview deployments.";

/** Whether pushes to the project's GitHub repository deploy, and turning it on. */
export function ProjectAutoDeployCard({
  projectId,
  repositoryUrl,
}: {
  projectId: string;
  repositoryUrl: string | null;
}) {
  const { busy, enable, grantAccess, state } = useAutoDeploy(
    projectId,
    repositoryUrl,
  );
  const view = state ? describe(state) : null;
  const action =
    state?.status === "off" ? (
      <Button
        disabled={busy}
        onClick={() => void enable()}
        size="sm"
        variant="hero"
      >
        {busy ? "Turning on…" : "Turn on auto deploy"}
      </Button>
    ) : state?.status === "needs_access" ? (
      <Button disabled={busy} onClick={grantAccess} size="sm" variant="hero">
        {busy ? "Opening GitHub…" : "Give GitHub access"}
      </Button>
    ) : null;

  return (
    <SettingsCard id="auto-deploy">
      <SettingsCardBody
        badge={
          state?.status === "on" ? (
            <SettingsBadge tone="primary">On</SettingsBadge>
          ) : state ? (
            <SettingsBadge>Off</SettingsBadge>
          ) : null
        }
        description={DESCRIPTION}
        icon={LiveGitBranch}
        title="Auto deploy"
      />
      <SettingsCardFooter
        action={action}
        helperText={view ?? "Checking GitHub…"}
      />
    </SettingsCard>
  );
}

function describe({ repository, status }: AutoDeployState): ReactNode {
  const repo = <span className="font-geist-mono">{repository}</span>;
  switch (status) {
    case "on":
      return <>Every push to {repo} deploys.</>;
    case "off":
      return <>Pushes to {repo} don't deploy yet.</>;
    case "needs_access":
      return (
        <>Multivrs needs permission to add a webhook to {repo} on GitHub.</>
      );
    case "not_admin":
      return (
        <>
          Only an admin of {repo} on GitHub can turn this on. Ask one to open
          this page.
        </>
      );
    case "no_repository":
      return "Link a GitHub repository under General to deploy on every push.";
    case "unavailable":
      return "Auto deploy isn't set up on this server yet.";
  }
}
