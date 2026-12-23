import "server-only";
import {
  groupIssues,
  ISSUE_WINDOW_DAYS,
  namesError,
} from "@/features/dashboard/lib/error-issues";
import type { ErrorIssue } from "@/features/dashboard/types/error-issue.types";
import { prisma } from "@/lib/prisma";

const DAY_MS = 86_400_000;

/**
 * Runtime errors from these projects over the last two weeks, grouped into
 * issues. Reads the latest 2,000 error lines without their stack frames,
 * which covers any healthy app.
 */
export async function listErrorIssues(
  projectIds: string[],
): Promise<{ issues: ErrorIssue[]; events: number; truncated: boolean }> {
  if (!projectIds.length) return { issues: [], events: 0, truncated: false };
  const rows = await prisma.deploymentLog.findMany({
    where: {
      level: "error",
      source: "runtime",
      createdAt: { gte: new Date(Date.now() - ISSUE_WINDOW_DAYS * DAY_MS) },
      deployment: { projectId: { in: projectIds } },
      NOT: { message: { startsWith: "at ", endsWith: ")" } },
    },
    select: {
      id: true,
      message: true,
      createdAt: true,
      deploymentId: true,
      requestId: true,
      deployment: { select: { projectId: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 2_000,
  });
  const errors = rows.filter((row) => namesError(row.message));
  return {
    issues: groupIssues(
      errors.map((row) => ({
        id: row.id,
        message: row.message,
        at: row.createdAt.toISOString(),
        projectId: row.deployment.projectId,
        deploymentId: row.deploymentId,
        requestId: row.requestId,
      })),
    ),
    events: errors.length,
    truncated: rows.length === 2_000,
  };
}
