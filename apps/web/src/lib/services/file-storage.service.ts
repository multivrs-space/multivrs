import "server-only";
import { createHmac } from "node:crypto";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  ConfigurationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@multivrs/error-utils";
import type { ProjectBlob } from "@prisma/client";
import type { z } from "zod";
import type {
  PreparedUpload,
  StorageUsage,
  StoredFile,
  StoredFilePage,
} from "@/features/dashboard/types/storage.types";
import { metricAllowance } from "@/lib/payments/billing-calculation";
import { prisma } from "@/lib/prisma";
import type {
  listFilesSchema,
  prepareUploadSchema,
} from "@/lib/schemas/storage.schemas";
import {
  projectsInScope,
  resolveBillingEntitlements,
} from "@/lib/services/billing-entitlement.service";
import { getProject } from "@/lib/services/project.service";
import type { ProjectActor } from "@/lib/services/project-key.service";
import { deploymentUrl } from "@/lib/services/serve.service";
import { recordUsageEvent } from "@/lib/services/usage-event.service";
import { r2Storage } from "@/lib/storage/r2";

/** How long someone has to send a file's bytes. */
const UPLOAD_SECONDS = 15 * 60;

/**
 * A project's files. Bytes go straight between whoever has them and the
 * store; this only says who may, and keeps the list.
 */

function toFile(row: ProjectBlob): StoredFile {
  return {
    pathname: row.pathname,
    size: Number(row.size),
    contentType: row.contentType,
    visibility: row.visibility === "private" ? "private" : "public",
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The project, if the viewer may do `action` on it, to act for it. */
export async function projectActor(
  userId: string,
  projectId: string,
  action: "read" | "update",
): Promise<ProjectActor> {
  const { ownerId } = await getProject(userId, projectId, action);
  return { projectId, ownerId };
}

export async function storageUsage(actor: ProjectActor): Promise<StorageUsage> {
  const { context, scopeKey } = await resolveBillingEntitlements(
    actor.ownerId,
    actor.projectId,
  );
  const held = await prisma.projectBlob.aggregate({
    where: { project: projectsInScope(scopeKey) },
    _count: { _all: true },
    _sum: { size: true },
  });
  const included = metricAllowance(context, "blob_storage_size");
  return {
    usedBytes: Number(held._sum.size ?? 0),
    files: held._count._all,
    includedBytes: included === null ? null : Number(included),
    paysForExtra: context.overagesEnabled && context.plan !== "hobby",
  };
}

/** Files by path, those under `prefix` only, a page at a time. */
export async function listFiles(
  actor: ProjectActor,
  { cursor, limit, prefix }: z.infer<typeof listFilesSchema>,
): Promise<StoredFilePage> {
  const rows = await prisma.projectBlob.findMany({
    where: {
      projectId: actor.projectId,
      status: "ready",
      pathname: {
        ...(prefix ? { startsWith: prefix } : {}),
        ...(cursor ? { gt: cursor } : {}),
      },
    },
    orderBy: { pathname: "asc" },
    take: limit + 1,
  });
  const files = rows.slice(0, limit).map(toFile);
  return {
    files,
    cursor: rows.length > limit ? (files.at(-1)?.pathname ?? null) : null,
  };
}

/**
 * Let someone send one file to one path. An existing file there stays until
 * the new one has arrived.
 */
export async function prepareUpload(
  actor: ProjectActor,
  input: z.infer<typeof prepareUploadSchema>,
): Promise<PreparedUpload> {
  const { projectId } = actor;
  const where = {
    projectId_pathname: { pathname: input.pathname, projectId },
  };
  const [usage, existing] = await Promise.all([
    storageUsage(actor),
    prisma.projectBlob.findUnique({ where }),
  ]);
  if (existing && !input.overwrite && existing.status === "ready") {
    throw new ConflictError("A file at that path already exists");
  }
  const after = usage.usedBytes - Number(existing?.size ?? 0) + input.size;
  if (
    usage.includedBytes !== null &&
    after > usage.includedBytes &&
    !usage.paysForExtra
  ) {
    throw new ConflictError(
      "This file doesn't fit in your plan's file storage. Delete some files, or turn on paid usage in Billing.",
    );
  }
  const storageKey = `blobs/${projectId}/${input.pathname}`;
  const data = {
    contentType: input.contentType,
    size: input.size,
    status: "pending",
    visibility: input.visibility,
  };
  await prisma.projectBlob.upsert({
    where,
    create: { ...data, pathname: input.pathname, projectId, storageKey },
    update: { ...data, checksum: null },
  });
  const { bucket, client } = r2Storage();
  const uploadUrl = await getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: bucket,
      ContentLength: input.size,
      ContentType: input.contentType,
      Key: storageKey,
      Metadata: { projectId, visibility: input.visibility },
    }),
    {
      expiresIn: UPLOAD_SECONDS,
      // The store itself refuses any other size or type, however often the
      // address is used before it runs out.
      signableHeaders: new Set(["content-length", "content-type"]),
    },
  );
  return {
    expiresIn: UPLOAD_SECONDS,
    headers: { "content-type": input.contentType },
    uploadUrl,
  };
}

async function removeObjects(keys: string[]) {
  if (!keys.length) return;
  const { bucket, client } = r2Storage();
  await client.send(
    new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }),
  );
}

/** What the store holds at a key, or null. */
async function storedObject(key: string) {
  const { bucket, client } = r2Storage();
  try {
    return await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
    );
  } catch (error) {
    if ((error as { name?: string }).name === "NotFound") return null;
    throw error;
  }
}

/** Check a file arrived as it was announced, and list it. */
export async function completeUpload(
  actor: ProjectActor,
  pathname: string,
): Promise<StoredFile> {
  const { ownerId, projectId } = actor;
  const row = await prisma.projectBlob.findUnique({
    where: { projectId_pathname: { pathname, projectId } },
  });
  if (!row) throw new NotFoundError("No upload was started for that path");
  if (row.status === "ready") return toFile(row);
  const object = await storedObject(row.storageKey);
  if (!object) throw new ConflictError("The file hasn't arrived yet");
  if (object.ContentLength !== Number(row.size)) {
    // Not what was allowed for: it must not stay, or be counted as less.
    await removeObjects([row.storageKey]);
    await prisma.projectBlob.delete({ where: { id: row.id } });
    throw new ValidationError("The file isn't the size that was announced");
  }
  const updated = await prisma.projectBlob.update({
    where: { id: row.id },
    data: {
      checksum: object.ETag?.replaceAll('"', "") ?? null,
      contentType: object.ContentType ?? row.contentType,
      status: "ready",
    },
  });
  await recordUsageEvent(ownerId, projectId, "blob_advanced_operations");
  return toFile(updated);
}

/** Where the project's own site serves its files from, once it's live. */
async function siteUrl(projectId: string): Promise<string | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { productionDeployment: { select: { id: true, url: true } } },
  });
  const live = project?.productionDeployment;
  const url = live ? (live.url ?? deploymentUrl(live.id)) : null;
  return url && !url.startsWith("/") ? url : null;
}

/**
 * An address for a file: lasting for a public one, for `expiresIn` seconds
 * for a private one. Before the project is live it's always a lent one.
 */
export async function fileUrl(
  actor: ProjectActor,
  pathname: string,
  expiresIn: number,
): Promise<{ url: string; expiresAt: string | null }> {
  const { projectId } = actor;
  const row = await prisma.projectBlob.findUnique({
    where: { projectId_pathname: { pathname, projectId } },
  });
  if (row?.status !== "ready") throw new NotFoundError("File not found");
  const expires = Math.floor(Date.now() / 1000) + expiresIn;
  const expiresAt = new Date(expires * 1000).toISOString();
  const site = await siteUrl(projectId);
  if (!site) {
    const { bucket, client } = r2Storage();
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: bucket, Key: row.storageKey }),
      { expiresIn },
    );
    return { url, expiresAt };
  }
  const path = pathname.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`/_multivrs/blob/${path}`, site);
  if (row.visibility !== "private") {
    return { url: url.toString(), expiresAt: null };
  }
  const secret = process.env.MULTIVRS_BLOB_SIGNING_SECRET;
  if (!secret) throw new ConfigurationError("Private files aren't set up here");
  url.searchParams.set("expires", String(expires));
  url.searchParams.set(
    "signature",
    createHmac("sha256", secret)
      .update(`${projectId}:${pathname}:${expires}`)
      .digest("hex"),
  );
  return { url: url.toString(), expiresAt };
}

/** Delete files by path; paths with no file are ignored. */
export async function deleteFiles(
  actor: ProjectActor,
  pathnames: string[],
): Promise<number> {
  const rows = await prisma.projectBlob.findMany({
    where: { projectId: actor.projectId, pathname: { in: pathnames } },
    select: { id: true, storageKey: true },
  });
  if (!rows.length) return 0;
  await removeObjects(rows.map((row) => row.storageKey));
  await prisma.projectBlob.deleteMany({
    where: { id: { in: rows.map((row) => row.id) } },
  });
  await recordUsageEvent(
    actor.ownerId,
    actor.projectId,
    "blob_advanced_operations",
    rows.length,
  );
  return rows.length;
}

/**
 * Settle uploads nobody finished: keep what arrived, at its real size, and
 * forget the rest. Runs hourly.
 */
export async function settleUploads(now = new Date()): Promise<number> {
  const rows = await prisma.projectBlob.findMany({
    where: {
      status: { not: "ready" },
      updatedAt: { lt: new Date(now.getTime() - 2 * UPLOAD_SECONDS * 1000) },
    },
    take: 200,
  });
  for (const row of rows) {
    const object = await storedObject(row.storageKey);
    const where = { id: row.id };
    if (!object) await prisma.projectBlob.delete({ where });
    else {
      await prisma.projectBlob.update({
        where,
        data: { size: object.ContentLength ?? 0, status: "ready" },
      });
    }
  }
  return rows.length;
}
