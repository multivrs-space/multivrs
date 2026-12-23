import { SegmentedNav } from "@/components/dashboard/SegmentedNav";
import { type OrbTone, StatusOrb } from "@/components/dashboard/StatusOrb";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import type { AnalyticsRange } from "@/features/dashboard/types/analytics.types";
import type { ProjectStatus } from "@/features/dashboard/types/project.types";

const STATUS: Record<ProjectStatus, { tone: OrbTone; label: string }> = {
  idle: { tone: "idle", label: "Not deployed" },
  ready: { tone: "ready", label: "Production" },
  building: { tone: "building", label: "Building" },
  error: { tone: "error", label: "Failed" },
};

interface ObservabilityHeaderProps {
  projectName: string;
  /** The project's latest production deployment. */
  status: ProjectStatus;
  title: string;
  description: string;
  view: string;
  range?: AnalyticsRange;
  plusEnabled: boolean;
  /** Hide the range control for views without a time series. */
  showRange?: boolean;
}

/** Shared title block for every Monitoring view. */
export function ObservabilityHeader({
  projectName,
  status,
  title,
  description,
  view,
  range,
  plusEnabled,
  showRange = true,
}: ObservabilityHeaderProps) {
  const state = STATUS[status];
  return (
    <DashboardPageHeader
      actions={
        <>
          <StatusOrb label={state.label} pill tone={state.tone} />
          {showRange ? (
            <SegmentedNav
              aria-label="Time range"
              items={(["24h", "7d", "30d"] as const).map((item) => ({
                label: item,
                href: `?view=${view}&range=${item}`,
                active: range === item,
                locked: item === "30d" && !plusEnabled,
              }))}
            />
          ) : null}
        </>
      }
      description={description}
      eyebrow={`${projectName} · Monitoring`}
      title={title}
    />
  );
}
