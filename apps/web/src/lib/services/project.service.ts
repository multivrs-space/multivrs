/**
 * Project service — all Project reads/writes go through here (never raw SQL in
 * UI/routes, per RULES.md §6). Rows are mapped to the wire contract from
 * `@multivrs/client` and validated on the way out.
 */
import "server-only";
import type {
  CreateProjectInput,
  Project,
  UpdateProjectInput,
} from "@multivrs/client";
import { projectSchema } from "@multivrs/client";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@multivrs/error-utils";
import type { Project as ProjectRow } from "@prisma/client";
import { storedBuildSettings } from "@/lib/deployments/build-settings";
import { prisma } from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/services/audit-event.service";
import { assertResourceAvailable } from "@/lib/services/billing-entitlement.service";
import {
  projectAccessWhere,
  projectRole,
  projectRoleInclude,
} from "@/lib/services/project-access";
import { withFreeAddress } from "@/lib/services/project-address.service";
import { RESERVED_PROJECT_SLUGS, slugify } from "@/lib/services/slug";

function toProject(row: ProjectRow): Project {
  return projectSchema.parse({
    id: row.id,
    name: row.name,
    slug: row.slug,
    address: row.address,
    framework: row.framework,
    repositoryUrl: row.repositoryUrl,
    rootDirectory: row.rootDirectory,
    installCommand: row.installCommand,
    buildCommand: row.buildCommand,
    outputDirectory: row.outputDirectory,
    ownerId: row.ownerId,
    organizationId: row.organizationId,
    productionDeploymentId: row.productionDeploymentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/**
 * Who owns a new project: the account it's created in. A team member
 * creating one in someone else's account needs a role that can create.
 */
async function accountOwnerFor(
  creatorId: string,
  account: string | undefined,
): Promise<string> {
  if (!account) return creatorId;
  const owner = await prisma.user.findUnique({
    where: { username: account },
    select: {
      id: true,
      accountTeam: {
        select: {
          members: {
            where: { userId: creatorId },
            select: { role: true },
            take: 1,
          },
        },
      },
    },
  });
  if (!owner || owner.id === creatorId) return creatorId;
  const role = owner.accountTeam?.members[0]?.role;
  if (!role || !canProject(role, "create")) {
    throw new ForbiddenError("Your team role cannot create projects here");
  }
  return owner.id;
}

export async function createProject(
  creatorId: string,
  input: CreateProjectInput,
): Promise<Project> {
  const ownerId = input.organizationId
    ? creatorId
    : await accountOwnerFor(creatorId, input.account);
  const slug = input.slug ?? slugify(input.name);
  if (RESERVED_PROJECT_SLUGS.has(slug)) {
    throw new ConflictError(
      `"${slug}" is reserved. Choose another project name.`,
    );
  }
  if (input.organizationId) {
    const member = await prisma.member.findUnique({
      where: {
        organizationId_userId: {
          organizationId: input.organizationId,
          userId: creatorId,
        },
      },
      select: { role: true },
    });
    if (!member || !canProject(member.role, "create")) {
      throw new ForbiddenError("Your workspace role cannot create projects");
    }
  }
  const existing = input.organizationId
    ? await prisma.project.findUnique({
        where: {
          organizationId_slug: { organizationId: input.organizationId, slug },
        },
      })
    : await prisma.project.findUnique({
        where: { ownerId_slug: { ownerId, slug } },
      });
  if (existing) {
    throw new ConflictError(`A project with slug "${slug}" already exists`);
  }
  const currentProjects = await prisma.project.count({
    where: input.organizationId
      ? { organizationId: input.organizationId }
      : { organizationId: null, ownerId },
  });
  await assertResourceAvailable({
    current: currentProjects,
    organizationId: input.organizationId,
    resource: "projects",
    userId: ownerId,
  });
  const row = await withFreeAddress(slug, ownerId, (address) =>
    prisma.project.create({
      data: {
        name: input.name,
        slug,
        address,
        framework: input.framework ?? null,
        repositoryUrl: input.repositoryUrl ?? null,
        ...storedBuildSettings(input),
        ownerId,
        organizationId: input.organizationId,
      },
    }),
  );
  await recordAuditEvent({
    action: "project.created",
    entityId: row.id,
    entityType: "project",
    projectId: row.id,
    userId: creatorId,
  });
  return toProject(row);
}

export async function listProjects(ownerId: string): Promise<Project[]> {
  const rows = await prisma.project.findMany({
    where: { OR: projectAccessWhere(ownerId) },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toProject);
}

export async function getProject(
  ownerId: string,
  id: string,
  action: ProjectAction = "read",
): Promise<Project> {
  const row = await prisma.project.findUnique({
    where: { id },
    include: projectRoleInclude(ownerId),
  });
  const memberRole = row ? projectRole(row) : undefined;
  if (
    !row ||
    (row.ownerId !== ownerId &&
      (!memberRole || !canProject(memberRole, action)))
  ) {
    throw new NotFoundError("Project not found");
  }
  return toProject(row);
}

export async function updateProject(
  ownerId: string,
  id: string,
  input: UpdateProjectInput,
): Promise<Project> {
  await getProject(ownerId, id, "update");
  const row = await prisma.project.update({
    data: {
      framework: input.framework,
      name: input.name,
      repositoryUrl: input.repositoryUrl,
      ...storedBuildSettings(input),
    },
    where: { id },
  });
  await recordAuditEvent({
    action: "project.updated",
    entityId: id,
    entityType: "project",
    projectId: id,
    userId: ownerId,
  });
  return toProject(row);
}

export async function deleteProject(
  ownerId: string,
  id: string,
): Promise<void> {
  await getProject(ownerId, id, "delete");
  await recordAuditEvent({
    action: "project.deleted",
    entityId: id,
    entityType: "project",
    projectId: id,
    userId: ownerId,
  });
  await prisma.project.delete({ where: { id } });
}

export type ProjectAction = "create" | "delete" | "deploy" | "read" | "update";

export function canProject(role: string, action: ProjectAction): boolean {
  if (role === "owner" || role === "admin") return true;
  if (role === "developer") return action !== "delete";
  return action === "read" && (role === "viewer" || role === "billing");
}
