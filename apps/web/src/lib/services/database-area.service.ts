import "server-only";
import type { DatabaseArea } from "@/features/dashboard/types/database-area.types";
import { prisma } from "@/lib/prisma";
import { accountOwnerIdForSlug } from "./dashboard-scope.service";
import { projectAccessWhere } from "./project-access";
import { dashboardDatabases } from "./project-database.service";
import { projectFavicon } from "./project-favicon";

/**
 * Everything under Multivrs Database that the viewer can see: what each
 * project has, and what the account keeps outside any project.
 */
export async function databaseArea(
  userId: string,
  username: string,
  projectSlug?: string,
): Promise<DatabaseArea | null> {
  const ownerId = await accountOwnerIdForSlug(username);
  if (!ownerId) return null;
  const inScope = {
    ownerId,
    OR: projectAccessWhere(userId),
    ...(projectSlug ? { slug: projectSlug } : {}),
  };
  const [rows, databases, files] = await Promise.all([
    prisma.project.findMany({
      where: inScope,
      select: {
        id: true,
        name: true,
        slug: true,
        address: true,
        productionDeploymentId: true,
        realtimeBlockedUntil: true,
        domains: {
          where: { verified: true },
          take: 1,
          select: { hostname: true },
        },
      },
      orderBy: { name: "asc" },
    }),
    dashboardDatabases(userId, username, projectSlug),
    prisma.projectBlob.groupBy({
      by: ["projectId"],
      where: { status: "ready", project: inScope },
      _count: { _all: true },
      _sum: { size: true },
    }),
  ]);
  const now = Date.now();
  return {
    projects: rows.map((project) => {
      const held = files.find((row) => row.projectId === project.id);
      return {
        id: project.id,
        name: project.name,
        slug: project.slug,
        faviconUrl: projectFavicon({
          address: project.address,
          productionDeploymentId: project.productionDeploymentId,
          hostname: project.domains[0]?.hostname ?? null,
        }),
        databases: databases.filter((one) => one.project?.id === project.id),
        files: {
          count: held?._count._all ?? 0,
          bytes: Number(held?._sum.size ?? 0),
        },
        realtimePaused: (project.realtimeBlockedUntil?.getTime() ?? 0) > now,
      };
    }),
    loose: databases.filter((one) => !one.project),
  };
}
