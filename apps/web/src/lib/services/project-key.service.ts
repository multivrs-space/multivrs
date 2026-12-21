import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { ConflictError, UnauthorizedError } from "@multivrs/error-utils";
import type { ProjectKeyData } from "@/features/dashboard/types/storage.types";
import { prisma } from "@/lib/prisma";
import { getProject } from "@/lib/services/project.service";

const PREFIX = "sk_proj_";
const MAX_KEYS = 20;
/** How fresh "last used" needs to be, so each call doesn't write. */
const LAST_USED_MS = 5 * 60_000;

/** The project a request acts for, and the account that owns it. */
export interface ProjectActor {
  projectId: string;
  ownerId: string;
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

function toData(row: {
  id: string;
  name: string;
  keyHint: string;
  lastUsedAt: Date | null;
  createdAt: Date;
}): ProjectKeyData {
  return {
    id: row.id,
    name: row.name,
    hint: row.keyHint,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listProjectKeys(userId: string, projectId: string) {
  await getProject(userId, projectId, "update");
  const rows = await prisma.projectKey.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toData);
}

/** Make a key. This is the only time the key itself can be seen. */
export async function createProjectKey(
  userId: string,
  projectId: string,
  name: string,
): Promise<ProjectKeyData & { key: string }> {
  await getProject(userId, projectId, "update");
  if ((await prisma.projectKey.count({ where: { projectId } })) >= MAX_KEYS) {
    throw new ConflictError(`A project can have ${MAX_KEYS} keys. Delete one.`);
  }
  const key = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const row = await prisma.projectKey.create({
    data: {
      projectId,
      name,
      keyHash: hashOf(key),
      keyHint: `${PREFIX}…${key.slice(-4)}`,
    },
  });
  return { ...toData(row), key };
}

export async function deleteProjectKey(
  userId: string,
  projectId: string,
  id: string,
) {
  await getProject(userId, projectId, "update");
  await prisma.projectKey.deleteMany({ where: { id, projectId } });
}

/** The project whose key a request carries. */
export async function projectFromKey(request: Request): Promise<ProjectActor> {
  const header = request.headers.get("authorization") ?? "";
  const key = header.startsWith("Bearer ") ? header.slice(7) : "";
  const row = key.startsWith(PREFIX)
    ? await prisma.projectKey.findUnique({
        where: { keyHash: hashOf(key) },
        include: { project: { select: { ownerId: true } } },
      })
    : null;
  if (!row) throw new UnauthorizedError("That project key isn't valid");
  if (Date.now() - (row.lastUsedAt?.getTime() ?? 0) > LAST_USED_MS) {
    await prisma.projectKey.updateMany({
      where: { id: row.id },
      data: { lastUsedAt: new Date() },
    });
  }
  return { projectId: row.projectId, ownerId: row.project.ownerId };
}
