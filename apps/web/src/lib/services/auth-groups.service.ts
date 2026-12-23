import "server-only";
import type { z } from "zod";
import type {
  AuthOrganizationDomain,
  AuthTeam,
} from "@/features/dashboard/types/auth-app.types";
import { authAdmin } from "@/lib/auth-apps/admin-client";
import type {
  addAuthOrganizationDomainSchema,
  authTeamSchema,
  updateAuthOrganizationDomainSchema,
} from "@/lib/schemas/auth-app.schemas";
import { requireAuthApp } from "./auth-app.service";

/** An organization of an Auth app, by the person asking. */
export interface OrganizationOf {
  userId: string;
  appId: string;
  organizationId: string;
}

async function call<T>(
  { userId, appId, organizationId }: OrganizationOf,
  part: string,
  method?: "DELETE" | "PATCH" | "POST" | "PUT",
  body?: unknown,
): Promise<T> {
  await requireAuthApp(userId, appId, method ? "update" : "read");
  return authAdmin<T>(`/apps/${appId}/organizations/${organizationId}${part}`, {
    actor: userId,
    body,
    method,
  });
}

/** The email domains whose people can join it. */
export function listAuthOrganizationDomains(
  of: OrganizationOf,
): Promise<{ data: AuthOrganizationDomain[] }> {
  return call(of, "/domains");
}

export function addAuthOrganizationDomain(
  of: OrganizationOf,
  body: z.infer<typeof addAuthOrganizationDomainSchema>,
): Promise<AuthOrganizationDomain> {
  return call(of, "/domains", "POST", body);
}

export function updateAuthOrganizationDomain(
  of: OrganizationOf,
  id: string,
  body: z.infer<typeof updateAuthOrganizationDomainSchema>,
): Promise<AuthOrganizationDomain> {
  return call(of, `/domains/${id}`, "PATCH", body);
}

/** Look for the DNS record that proves it. */
export function verifyAuthOrganizationDomain(
  of: OrganizationOf,
  id: string,
): Promise<AuthOrganizationDomain> {
  return call(of, `/domains/${id}/verify`, "POST");
}

export function removeAuthOrganizationDomain(
  of: OrganizationOf,
  id: string,
): Promise<void> {
  return call(of, `/domains/${id}`, "DELETE");
}

export function listAuthTeams(
  of: OrganizationOf,
): Promise<{ data: AuthTeam[] }> {
  return call(of, "/teams");
}

export function createAuthTeam(
  of: OrganizationOf,
  body: z.infer<typeof authTeamSchema>,
): Promise<AuthTeam> {
  return call(of, "/teams", "POST", body);
}

export function renameAuthTeam(
  of: OrganizationOf,
  id: string,
  body: z.infer<typeof authTeamSchema>,
): Promise<AuthTeam> {
  return call(of, `/teams/${id}`, "PATCH", body);
}

export function deleteAuthTeam(of: OrganizationOf, id: string): Promise<void> {
  return call(of, `/teams/${id}`, "DELETE");
}

export function setAuthTeamMember(
  of: OrganizationOf,
  id: string,
  memberId: string,
  inside: boolean,
): Promise<void> {
  const part = `/teams/${id}/members/${memberId}`;
  return call(of, part, inside ? "PUT" : "DELETE");
}
