import "server-only";
import { namesError } from "@/features/dashboard/lib/error-issues";
import type { AnalyticsRange } from "@/features/dashboard/types/analytics.types";
import type { ObservabilityData } from "@/features/dashboard/types/observability.types";
import { prisma } from "@/lib/prisma";
import { getProjectAnalytics } from "@/lib/services/analytics.service";
import { getProject } from "@/lib/services/project.service";

export async function getProjectObservability(
  userId: string,
  projectId: string,
  range: AnalyticsRange = "24h",
): Promise<ObservabilityData> {
  await getProject(userId, projectId);
  const [analytics, activeDeployments, errorDeployments, errors] =
    await Promise.all([
      getProjectAnalytics(projectId, range),
      prisma.deployment.count({
        where: { projectId, status: { in: ["queued", "building", "ready"] } },
      }),
      prisma.deployment.count({ where: { projectId, status: "error" } }),
      prisma.deploymentLog.findMany({
        where: {
          deployment: { projectId },
          level: "error",
          source: "runtime",
          NOT: { message: { startsWith: "at ", endsWith: ")" } },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          createdAt: true,
          deploymentId: true,
          message: true,
        },
        // Enough lines to find eight errors among their details.
        take: 200,
      }),
    ]);
  return {
    activeDeployments,
    averageLatency: analytics.averageLatency,
    bandwidthBytes: analytics.bandwidthBytes,
    errorDeployments,
    errorRate: analytics.errorRate,
    recentErrors: errors
      .filter((error) => namesError(error.message))
      .slice(0, 8)
      .map((error) => ({
        ...error,
        createdAt: error.createdAt.toISOString(),
      })),
    requests: analytics.requests,
    range,
    series: analytics.series,
    state: analytics.state,
  };
}
