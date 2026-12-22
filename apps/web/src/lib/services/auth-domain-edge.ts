import "server-only";
import { prisma } from "@/lib/prisma";
import {
  deleteEdgeHostname,
  readEdgeHostname,
} from "@/lib/services/cloudflare-hostname.service";
import { logWarning } from "@/lib/services/logger.service";

/** Whether a project already serves this name. */
export async function projectUsesDomain(hostname: string): Promise<boolean> {
  const found = await prisma.domain.findUnique({
    select: { id: true },
    where: { hostname },
  });
  return found !== null;
}

/**
 * Stop answering on a domain an app had in use. Never fails: what's left
 * behind only costs us a hostname nobody points at.
 */
export async function releaseAuthDomain(hostname: string): Promise<void> {
  try {
    if (await projectUsesDomain(hostname)) return;
    const edge = await readEdgeHostname(hostname);
    if (edge?.id) await deleteEdgeHostname(edge.id);
  } catch (error) {
    logWarning("auth_apps.domain_not_released", error);
  }
}
