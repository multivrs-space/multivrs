import "server-only";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@multivrs/error-utils";
import { cache } from "react";
import type { z } from "zod";
import type {
  AuthAppDetail,
  AuthAppOverview,
  AuthAppSettings,
  AuthEnvironment,
  AuthEnvironmentKeys,
  AuthInvitationPage,
  AuthInviteResult,
  AuthLogKind,
  AuthLogPage,
  AuthOrganization,
  AuthOrganizationInvitation,
  AuthOrganizationMember,
  AuthOverviewBy,
  AuthProviderSetup,
  AuthSecretKey,
  AuthUser,
  AuthUserDetail,
  CreatedAuthApp,
  DashboardAuthApp,
} from "@/features/dashboard/types/auth-app.types";
import { authAdmin, authServiceConfigured } from "@/lib/auth-apps/admin-client";
import { prisma } from "@/lib/prisma";
import type {
  AuthAppSettingsPatch,
  authInvitationSearchSchema,
  authOrganizationSearchSchema,
  authProviderCredentialsSchema,
  authUserSearchSchema,
  createAuthAppSchema,
  createAuthOrganizationSchema,
  inviteToAuthOrganizationSchema,
  updateAuthAppSchema,
  updateAuthOrganizationSchema,
} from "@/lib/schemas/auth-app.schemas";
import { releaseAuthDomain } from "@/lib/services/auth-domain-edge";
import { resolveBillingEntitlements } from "@/lib/services/billing-entitlement.service";
import { accountOwnerIdForSlug } from "@/lib/services/dashboard-scope.service";
import { decryptEnvironmentValue } from "@/lib/services/environment-crypto.service";
import { saveEnvironmentVariable } from "@/lib/services/environment-variable.service";
import { logWarning } from "@/lib/services/logger.service";
import { getProject, type ProjectAction } from "@/lib/services/project.service";
import { projectAccessWhere } from "@/lib/services/project-access";
import { canUseAccount } from "@/lib/services/project-database.service";

/** An app as the Auth service returns it. */
interface ServiceApp {
  id: string;
  slug: string;
  name: string;
  owner_account: string;
  project_id: string | null;
  environment: AuthEnvironment;
  settings: AuthAppSettings;
  created_at: string;
  domain: string | null;
  domain_active: boolean;
}

/** A new environment, as the Auth service returns it. */
interface ServiceCreated {
  issuer: string;
  client_id: string;
  secret_key: string;
}

interface ServiceAppDetail {
  app: ServiceApp;
  issuer: string;
  sibling_id: string | null;
  providers: Record<
    string,
    {
      source: "own" | "shared" | "none";
      client_id: string | null;
      callback_url: string;
      label: string;
      icon: AuthProviderSetup["icon"];
      icon_url: string | null;
      needs: string[];
      options: Record<string, string> | null;
    }
  >;
  provider_order: string[];
}

interface LinkedProject {
  id: string;
  name: string;
  slug: string;
}

const PROJECT_SELECT = { id: true, name: true, slug: true } as const;
const VARIABLES = {
  issuer: "MULTIVRS_AUTH_ISSUER",
  clientId: "MULTIVRS_AUTH_CLIENT_ID",
  secretKey: "MULTIVRS_AUTH_SECRET_KEY",
} as const;

interface FoundApp extends ServiceAppDetail {
  project: LinkedProject | null;
}

/**
 * Whether the viewer may do `action` on an app: through the project it is
 * linked to, or its account. A link to a deleted project counts as none.
 */
async function mayUse(
  userId: string,
  app: ServiceApp,
  project: LinkedProject | null,
  action: ProjectAction,
): Promise<boolean> {
  if (!project) return canUseAccount(userId, app.owner_account, action);
  return getProject(userId, project.id, action)
    .then(() => true)
    .catch(() => false);
}

/** The app, if the viewer may do `action` on it. Every call starts here. */
async function findApp(
  userId: string,
  appId: string,
  action: ProjectAction,
): Promise<FoundApp> {
  const found = await authAdmin<ServiceAppDetail>(`/apps/${appId}`, {
    actor: userId,
  });
  const project = found.app.project_id
    ? await prisma.project.findUnique({
        where: { id: found.app.project_id },
        select: PROJECT_SELECT,
      })
    : null;
  // The same not-found for one the viewer can't reach.
  if (!(await mayUse(userId, found.app, project, action))) {
    throw new NotFoundError("Auth app not found");
  }
  return { ...found, project };
}

/** Refuses, as not found, unless the viewer may do `action` on the app. */
export async function requireAuthApp(
  userId: string,
  appId: string,
  action: ProjectAction,
): Promise<ServiceApp> {
  return (await findApp(userId, appId, action)).app;
}

/** Every app in scope: the account's, or one project's. */
export async function dashboardAuthApps(
  userId: string,
  username: string,
  projectSlug?: string,
): Promise<DashboardAuthApp[]> {
  if (!authServiceConfigured()) return [];
  const ownerId = await accountOwnerIdForSlug(username);
  if (!ownerId) return [];
  const { data } = await authAdmin<{
    data: {
      id: string;
      slug: string;
      name: string;
      project_id: string | null;
      created_at: string;
      users: number;
      development_id: string | null;
      development_users: number;
      issuer: string;
    }[];
  }>("/apps", { actor: userId, query: { owner: ownerId } });
  const linked = data.flatMap((app) => app.project_id ?? []);
  const [ownAccount, existing, reachable] = await Promise.all([
    canUseAccount(userId, ownerId, "read"),
    prisma.project.findMany({
      where: { id: { in: linked } },
      select: { id: true },
    }),
    prisma.project.findMany({
      where: { id: { in: linked }, OR: projectAccessWhere(userId) },
      select: PROJECT_SELECT,
    }),
  ]);
  const exists = new Set(existing.map((project) => project.id));
  const projects = new Map(reachable.map((project) => [project.id, project]));
  return data.flatMap((app) => {
    const project = projects.get(app.project_id ?? "") ?? null;
    const visible =
      app.project_id && exists.has(app.project_id)
        ? project !== null
        : ownAccount;
    if (!visible || (projectSlug && project?.slug !== projectSlug)) return [];
    return {
      id: app.id,
      name: app.name,
      slug: app.slug,
      issuer: app.issuer,
      users: app.users,
      development: app.development_id
        ? { id: app.development_id, users: app.development_users }
        : null,
      createdAt: app.created_at,
      project,
    };
  });
}

/** The Auth app a project uses, for connecting the rest of it. */
export interface ProjectAuthApp {
  id: string;
  name: string;
  issuer: string;
  redirectUrls: string[];
  development: { id: string; issuer: string } | null;
}

/**
 * A project's Auth app, by its Production side. With several, the one that
 * was just added (`preferId`, either side) or whose keys are in its
 * variables; else none, since we can't tell which is meant.
 */
export async function projectAuthApp(
  userId: string,
  project: { id: string; ownerId: string },
  preferId?: string,
): Promise<ProjectAuthApp | null> {
  const { data } = await authAdmin<{
    data: {
      id: string;
      project_id: string | null;
      development_id: string | null;
    }[];
  }>("/apps", { actor: userId, query: { owner: project.ownerId } });
  const linked = data.filter((app) => app.project_id === project.id);
  let chosen = linked.length === 1 ? linked[0] : undefined;
  if (linked.length > 1) {
    const current = await savedClientId(project.id);
    chosen =
      linked.find((app) => app.id === current) ??
      linked.find((app) =>
        [app.id, app.development_id].includes(preferId ?? ""),
      );
  }
  if (!chosen) return null;
  const [production, development] = await Promise.all([
    findApp(userId, chosen.id, "update"),
    chosen.development_id
      ? findApp(userId, chosen.development_id, "update")
      : null,
  ]);
  return {
    id: production.app.id,
    name: production.app.name,
    issuer: production.issuer,
    redirectUrls: production.app.settings.allowed_redirect_urls,
    development: development
      ? { id: development.app.id, issuer: development.issuer }
      : null,
  };
}

/** The app whose keys a project's variables hold. */
async function savedClientId(projectId: string): Promise<string | null> {
  const row = await prisma.environmentVariable.findUnique({
    where: { projectId_key: { key: VARIABLES.clientId, projectId } },
  });
  return row ? decryptEnvironmentValue(row) : null;
}

/**
 * Put Production's keys in its project's variables, with a new secret key.
 * "taken" when another app's are there; those are never replaced.
 */
export async function saveAuthKeysToProject(
  userId: string,
  appId: string,
): Promise<"failed" | "ready" | "saved" | "taken"> {
  const { app, issuer, project } = await findApp(userId, appId, "update");
  if (!project || app.environment !== "production") return "failed";
  const rows = await prisma.environmentVariable.findMany({
    where: { key: { in: Object.values(VARIABLES) }, projectId: project.id },
    select: { key: true },
  });
  if (rows.length && (await savedClientId(project.id)) !== app.id) {
    return "taken";
  }
  const has = new Set(rows.map(({ key }) => key));
  if (has.size === Object.keys(VARIABLES).length) return "ready";
  // The secret comes last: if there's no room for more, none is made.
  const open = await saveVariablesTo(userId, project.id, {
    ...(has.has(VARIABLES.clientId) ? {} : { [VARIABLES.clientId]: app.id }),
    ...(has.has(VARIABLES.issuer) ? {} : { [VARIABLES.issuer]: issuer }),
  });
  if (!open) return "failed";
  if (has.has(VARIABLES.secretKey)) return "saved";
  const { savedToProject } = await createAuthKey(userId, appId, true);
  return savedToProject ? "saved" : "failed";
}

/** Whether the app's account pays, so its pages may leave our name off. */
async function mayHideBadge(app: ServiceApp): Promise<boolean> {
  const { context } = await resolveBillingEntitlements(
    app.owner_account,
    app.project_id,
  );
  return context.isLimitExempt || context.plan !== "hobby";
}

/** Cached per request: the page and its layout ask for the same app. */
export const getAuthApp = cache(async function getAuthApp(
  userId: string,
  appId: string,
): Promise<AuthAppDetail> {
  const {
    app,
    issuer,
    project,
    providers,
    provider_order: order,
    sibling_id: siblingId,
  } = await findApp(userId, appId, "read");
  const [canEdit, canDelete, canHideBadge] = await Promise.all([
    mayUse(userId, app, project, "update"),
    mayUse(userId, app, project, "delete"),
    mayHideBadge(app),
  ]);
  return {
    id: app.id,
    name: app.name,
    slug: app.slug,
    issuer,
    environment: app.environment,
    siblingId,
    createdAt: app.created_at,
    project,
    settings: canEdit
      ? app.settings
      : {
          ...app.settings,
          // Other people's addresses; only editors need them.
          restrictions: {
            ...app.settings.restrictions,
            allowlist: [],
            blocklist: [],
          },
        },
    providers: order.flatMap((id) => {
      const setup = providers[id];
      return setup
        ? {
            id,
            label: setup.label,
            icon: setup.icon,
            iconUrl: setup.icon_url,
            needs: setup.needs,
            options: (canEdit && setup.options) || {},
            source: setup.source,
            clientId: canEdit ? setup.client_id : null,
            callbackUrl: setup.callback_url,
          }
        : [];
    }),
    canEdit,
    canDelete,
    canHideBadge,
  };
});

/** The project to link to, if the viewer can change it and it fits the app's account. */
async function linkableProject(
  userId: string,
  projectId: string,
  ownerId: string | null,
) {
  const project = await getProject(userId, projectId, "update");
  if (ownerId && project.ownerId !== ownerId) {
    throw new ValidationError("That project belongs to another account");
  }
  return project;
}

function environmentKeys(made: ServiceCreated): AuthEnvironmentKeys {
  return {
    id: made.client_id,
    issuer: made.issuer,
    secretKey: made.secret_key,
  };
}

/**
 * Make an app, with both its environments. With a project it is linked there
 * and (if asked) Production's keys are saved to the project's variables,
 * ready for its next deployment.
 */
export async function createAuthApp(
  userId: string,
  input: z.infer<typeof createAuthAppSchema>,
): Promise<CreatedAuthApp> {
  const ownerId = await accountOwnerIdForSlug(input.account);
  if (!ownerId) throw new NotFoundError("Account not found");
  const project = input.projectId
    ? await linkableProject(userId, input.projectId, ownerId)
    : null;
  if (!project && !(await canUseAccount(userId, ownerId, "create"))) {
    throw new NotFoundError("Account not found");
  }
  const saveVariables = Boolean(project && input.saveVariables);
  if (project && saveVariables) {
    const taken = await prisma.environmentVariable.findFirst({
      where: { projectId: project.id, key: { in: Object.values(VARIABLES) } },
      select: { key: true },
    });
    if (taken) {
      throw new ConflictError(
        `${project.name} already has a ${taken.key} variable. Remove it, or create this app without saving variables.`,
      );
    }
  }
  const created = await authAdmin<
    ServiceCreated & { development: ServiceCreated }
  >("/apps", {
    actor: userId,
    body: {
      name: input.name,
      slug: input.slug,
      owner_account: ownerId,
      project_id: project?.id ?? null,
    },
    method: "POST",
  });
  const savedToProject =
    project && saveVariables
      ? await saveVariablesTo(userId, project.id, {
          [VARIABLES.issuer]: created.issuer,
          [VARIABLES.clientId]: created.client_id,
          [VARIABLES.secretKey]: created.secret_key,
        })
      : false;
  return {
    name: input.name,
    projectName: project?.name ?? null,
    production: environmentKeys(created),
    development: environmentKeys(created.development),
    savedToProject,
  };
}

/** For an app made before environments, or whose development one is gone. */
export async function addAuthDevelopment(
  userId: string,
  appId: string,
): Promise<AuthEnvironmentKeys> {
  await findApp(userId, appId, "update");
  return environmentKeys(
    await authAdmin<ServiceCreated>(`/apps/${appId}/development`, {
      actor: userId,
      method: "POST",
    }),
  );
}

/** Returns the providers left off where the other side has no credentials. */
export async function copyAuthSettings(
  userId: string,
  appId: string,
): Promise<{ skipped: string[] }> {
  await findApp(userId, appId, "update");
  return authAdmin<{ skipped: string[] }>(`/apps/${appId}/settings/copy`, {
    actor: userId,
    method: "POST",
  });
}

/**
 * Save Production's variables, for production deployments only: a preview or
 * someone's computer must never reach real users by default.
 * True when every one was saved. The app works either way, so never throws.
 */
async function saveVariablesTo(
  userId: string,
  projectId: string,
  values: Record<string, string>,
): Promise<boolean> {
  try {
    for (const [key, value] of Object.entries(values)) {
      await saveEnvironmentVariable(userId, projectId, {
        key,
        targets: ["production"],
        value,
      });
    }
    return true;
  } catch (error) {
    logWarning("auth_apps.variables_not_saved", error);
    return false;
  }
}

export async function updateAuthApp(
  userId: string,
  appId: string,
  input: z.infer<typeof updateAuthAppSchema>,
): Promise<{ leftProjectId: string | null; productionId: string }> {
  const {
    app,
    project,
    sibling_id: siblingId,
  } = await findApp(userId, appId, "update");
  if (input.projectId) {
    await linkableProject(userId, input.projectId, app.owner_account);
  } else if (
    input.projectId === null &&
    !(await canUseAccount(userId, app.owner_account, "update"))
  ) {
    // Unlinking hands the app to the account, so it takes the account's access.
    throw new NotFoundError("Auth app not found");
  }
  await authAdmin<void>(`/apps/${appId}`, {
    actor: userId,
    body: {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.projectId === undefined ? {} : { project_id: input.projectId }),
    },
    method: "PATCH",
  });
  const moved =
    input.projectId !== undefined && project?.id !== input.projectId;
  return {
    leftProjectId: moved ? (project?.id ?? null) : null,
    productionId:
      app.environment === "development" && siblingId ? siblingId : app.id,
  };
}

/** Deletes every user, session and key in it too. */
export async function deleteAuthApp(userId: string, appId: string) {
  const { app } = await findApp(userId, appId, "delete");
  if (app.domain && app.domain_active) await releaseAuthDomain(app.domain);
  await authAdmin<void>(`/apps/${appId}`, { actor: userId, method: "DELETE" });
}

export async function updateAuthAppSettings(
  userId: string,
  appId: string,
  patch: AuthAppSettingsPatch,
): Promise<AuthAppSettings> {
  const { app } = await findApp(userId, appId, "update");
  if (patch.branding?.hide_badge && !(await mayHideBadge(app))) {
    throw new ValidationError(
      "Hiding “Secured by Multivrs” comes with Pro. Upgrade to turn it off.",
    );
  }
  const { settings } = await authAdmin<{ settings: AuthAppSettings }>(
    `/apps/${appId}/settings`,
    { actor: userId, body: patch, method: "PATCH" },
  );
  return settings;
}

export async function saveAuthProvider(
  userId: string,
  appId: string,
  provider: string,
  credentials: z.infer<typeof authProviderCredentialsSchema>,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/providers/${provider}`, {
    actor: userId,
    body: {
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      options: credentials.options,
      custom: credentials.custom,
    },
    method: "PUT",
  });
}

/** Returns the methods left on: one with no credentials at all turns off. */
export async function removeAuthProvider(
  userId: string,
  appId: string,
  provider: string,
): Promise<AuthAppSettings["methods"]> {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/providers/${provider}`, {
    actor: userId,
    method: "DELETE",
  });
  return (await findApp(userId, appId, "update")).app.settings.methods;
}

/** The app's working secret keys, oldest first; only their last characters. */
export async function listAuthKeys(
  userId: string,
  appId: string,
): Promise<AuthSecretKey[]> {
  await findApp(userId, appId, "update");
  const { data } = await authAdmin<{
    data: {
      id: string;
      kind: string;
      hint: string;
      created_at: string;
      revoked_at: string | null;
    }[];
  }>(`/apps/${appId}/keys`, { actor: userId });
  return data
    .filter((key) => key.kind === "secret" && !key.revoked_at)
    .map((key) => ({ id: key.id, hint: key.hint, createdAt: key.created_at }));
}

/** A new key beside the old ones, so servers can switch before one is revoked. */
export async function createAuthKey(
  userId: string,
  appId: string,
  saveToProject: boolean,
): Promise<{ secretKey: string; savedToProject: boolean }> {
  const { app, project } = await findApp(userId, appId, "update");
  const { secret_key: secretKey } = await authAdmin<{ secret_key: string }>(
    `/apps/${appId}/keys/secret`,
    { actor: userId, method: "POST" },
  );
  const savedToProject =
    project && saveToProject && app.environment === "production"
      ? await saveVariablesTo(userId, project.id, {
          [VARIABLES.secretKey]: secretKey,
        })
      : false;
  return { savedToProject, secretKey };
}

export async function revokeAuthKey(
  userId: string,
  appId: string,
  keyId: string,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/keys/${keyId}/revoke`, {
    actor: userId,
    method: "POST",
  });
}

export async function rotateAuthSigningKey(userId: string, appId: string) {
  await findApp(userId, appId, "update");
  await authAdmin<unknown>(`/apps/${appId}/signing-keys/rotate`, {
    actor: userId,
    method: "POST",
  });
}

export async function authAppOverview(
  userId: string,
  appId: string,
  by: AuthOverviewBy,
): Promise<AuthAppOverview> {
  await findApp(userId, appId, "read");
  return authAdmin<AuthAppOverview>(`/apps/${appId}/overview`, {
    actor: userId,
    query: { by },
  });
}

/** Who is waiting, invited or in, a page at a time. */
export async function listAuthInvitations(
  userId: string,
  appId: string,
  { status, query, offset }: z.infer<typeof authInvitationSearchSchema>,
): Promise<AuthInvitationPage> {
  await findApp(userId, appId, "read");
  return authAdmin<AuthInvitationPage>(`/apps/${appId}/invitations`, {
    actor: userId,
    query: { limit: AUTH_USERS_PAGE, offset, query, status },
  });
}

/** Emails each address a link to sign up, whether or not they asked. */
export async function inviteAuthUsers(
  userId: string,
  appId: string,
  emails: string[],
): Promise<AuthInviteResult> {
  await findApp(userId, appId, "update");
  return authAdmin<AuthInviteResult>(`/apps/${appId}/invitations`, {
    actor: userId,
    body: { emails },
    method: "POST",
  });
}

export async function removeAuthInvitation(
  userId: string,
  appId: string,
  invitationId: string,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/invitations/${invitationId}`, {
    actor: userId,
    method: "DELETE",
  });
}

type OrganizationPart =
  | "/members"
  | `/members/${string}`
  | "/invitations"
  | `/invitations/${string}`;

/** Read or change something about one of the app's organizations. */
async function organizationCall<T>(
  userId: string,
  appId: string,
  id: string | null,
  part: OrganizationPart | "",
  init: {
    method?: "POST" | "PATCH" | "DELETE";
    body?: unknown;
    query?: Record<string, string | number>;
  } = {},
): Promise<T> {
  await findApp(userId, appId, init.method ? "update" : "read");
  const one = id ? `/${id}` : "";
  return authAdmin<T>(`/apps/${appId}/organizations${one}${part}`, {
    actor: userId,
    ...init,
  });
}

/** Only what the dashboard shows; metadata stays on the server. */
function toOrganization(organization: AuthOrganization): AuthOrganization {
  return {
    id: organization.id,
    slug: organization.slug,
    name: organization.name,
    image_url: organization.image_url,
    members: organization.members,
    created_at: organization.created_at,
  };
}

type OrganizationSearch = z.infer<typeof authOrganizationSearchSchema>;

export async function listAuthOrganizations(
  userId: string,
  appId: string,
  { query, offset }: OrganizationSearch,
): Promise<{ data: AuthOrganization[]; total: number }> {
  const page = await organizationCall<{
    data: AuthOrganization[];
    total: number;
  }>(userId, appId, null, "", {
    query: { limit: AUTH_USERS_PAGE, offset, query },
  });
  return { data: page.data.map(toOrganization), total: page.total };
}

export async function createAuthOrganization(
  userId: string,
  appId: string,
  body: z.infer<typeof createAuthOrganizationSchema>,
): Promise<AuthOrganization> {
  return toOrganization(
    await organizationCall<AuthOrganization>(userId, appId, null, "", {
      body,
      method: "POST",
    }),
  );
}

export async function updateAuthOrganization(
  userId: string,
  appId: string,
  id: string,
  body: z.infer<typeof updateAuthOrganizationSchema>,
): Promise<AuthOrganization> {
  return toOrganization(
    await organizationCall<AuthOrganization>(userId, appId, id, "", {
      body,
      method: "PATCH",
    }),
  );
}

export async function deleteAuthOrganization(
  userId: string,
  appId: string,
  id: string,
) {
  await organizationCall<void>(userId, appId, id, "", { method: "DELETE" });
}

export async function listAuthOrganizationMembers(
  userId: string,
  appId: string,
  id: string,
  { query, offset }: OrganizationSearch,
): Promise<{ data: AuthOrganizationMember[]; total: number }> {
  return organizationCall(userId, appId, id, "/members", {
    query: { limit: AUTH_USERS_PAGE, offset, query },
  });
}

/** Give a member another role, or with none take them out. */
export async function changeAuthOrganizationMember(
  userId: string,
  appId: string,
  id: string,
  memberId: string,
  role: string | null,
) {
  await organizationCall<void>(
    userId,
    appId,
    id,
    `/members/${memberId}`,
    role ? { body: { role }, method: "PATCH" } : { method: "DELETE" },
  );
}

export async function listAuthOrganizationInvitations(
  userId: string,
  appId: string,
  id: string,
): Promise<{ data: AuthOrganizationInvitation[] }> {
  return organizationCall(userId, appId, id, "/invitations");
}

export async function inviteToAuthOrganization(
  userId: string,
  appId: string,
  id: string,
  body: z.infer<typeof inviteToAuthOrganizationSchema>,
): Promise<AuthInviteResult> {
  return organizationCall(userId, appId, id, "/invitations", {
    body,
    method: "POST",
  });
}

export async function removeAuthOrganizationInvitation(
  userId: string,
  appId: string,
  id: string,
  invitationId: string,
) {
  await organizationCall<void>(
    userId,
    appId,
    id,
    `/invitations/${invitationId}`,
    { method: "DELETE" },
  );
}

export const AUTH_USERS_PAGE = 50;

export async function searchAuthUsers(
  userId: string,
  appId: string,
  { query, offset, sort, order }: z.infer<typeof authUserSearchSchema>,
): Promise<{ data: AuthUser[]; total: number }> {
  await findApp(userId, appId, "read");
  const page = await authAdmin<{ data: AuthUser[]; total: number }>(
    `/apps/${appId}/users`,
    {
      actor: userId,
      query: { limit: AUTH_USERS_PAGE, offset, order, query, sort },
    },
  );
  return { data: page.data.map(toUser), total: page.total };
}

/** Only what the list shows; metadata stays on the server. */
function toUser(user: AuthUser): AuthUser {
  return {
    id: user.id,
    email: user.email,
    email_verified: user.email_verified,
    username: user.username,
    name: user.name,
    image_url: user.image_url,
    banned: user.banned,
    created_at: user.created_at,
    last_active_at: user.last_active_at,
    last_sign_in_at: user.last_sign_in_at,
  };
}

export async function getAuthUser(
  userId: string,
  appId: string,
  authUserId: string,
): Promise<AuthUserDetail> {
  const { app, project } = await findApp(userId, appId, "read");
  const [detail, canEdit] = await Promise.all([
    authAdmin<AuthUserDetail>(`/apps/${appId}/users/${authUserId}`, {
      actor: userId,
    }),
    mayUse(userId, app, project, "update"),
  ]);
  return {
    ...detail,
    user: {
      ...toUser(detail.user),
      public_metadata: detail.user.public_metadata,
      private_metadata: canEdit ? detail.user.private_metadata : null,
      unsafe_metadata: detail.user.unsafe_metadata,
    },
  };
}

export async function setAuthUserBanned(
  userId: string,
  appId: string,
  authUserId: string,
  banned: boolean,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/users/${authUserId}/banned`, {
    actor: userId,
    body: { banned },
    method: "PUT",
  });
}

/** For someone who lost their phone and their backup codes. */
export async function resetAuthUserTwoFactor(
  userId: string,
  appId: string,
  authUserId: string,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/users/${authUserId}/two-factor`, {
    actor: userId,
    method: "DELETE",
  });
}

export async function signOutAuthUser(
  userId: string,
  appId: string,
  authUserId: string,
): Promise<{ revoked: number }> {
  await findApp(userId, appId, "update");
  return authAdmin<{ revoked: number }>(
    `/apps/${appId}/users/${authUserId}/sign-out`,
    { actor: userId, method: "POST" },
  );
}

export async function deleteAuthUser(
  userId: string,
  appId: string,
  authUserId: string,
) {
  await findApp(userId, appId, "update");
  await authAdmin<void>(`/apps/${appId}/users/${authUserId}`, {
    actor: userId,
    method: "DELETE",
  });
}

export async function authAppLogs(
  userId: string,
  appId: string,
  kind: AuthLogKind,
  before?: number,
): Promise<AuthLogPage> {
  await findApp(userId, appId, "read");
  return authAdmin<AuthLogPage>(`/apps/${appId}/logs`, {
    actor: userId,
    query: { before, kind: kind === "all" ? undefined : kind },
  });
}
