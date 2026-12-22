/**
 * The name a project answers on under the deployment domain. One project per
 * name across every account, and a deleted project's name only goes back to
 * the account that had it.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { RESERVED_ADDRESSES } from "@/lib/services/slug";

/** One DNS label. */
const MAX_LENGTH = 63;
const SUFFIX_LENGTH = 6;
const ATTEMPTS = 5;

const trimmed = (slug: string, length: number) =>
  slug.slice(0, length).replace(/-+$/, "");

async function isFree(address: string, ownerId: string): Promise<boolean> {
  if (RESERVED_ADDRESSES.has(address)) return false;
  const [project, retired] = await Promise.all([
    prisma.project.findUnique({ where: { address }, select: { id: true } }),
    prisma.retiredProjectAddress.findUnique({ where: { address } }),
  ]);
  return !project && (!retired || retired.ownerId === ownerId);
}

/** The slug itself when it's free, or the slug with a few letters after it. */
async function freeAddress(slug: string, ownerId: string): Promise<string> {
  const plain = trimmed(slug, MAX_LENGTH);
  if (await isFree(plain, ownerId)) return plain;
  const suffix = randomBytes(SUFFIX_LENGTH / 2).toString("hex");
  return `${trimmed(slug, MAX_LENGTH - SUFFIX_LENGTH - 1)}-${suffix}`;
}

/** Create something with a free address, again if another project took it. */
export async function withFreeAddress<T>(
  slug: string,
  ownerId: string,
  create: (address: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const address = await freeAddress(slug, ownerId);
    try {
      return await create(address);
    } catch (error) {
      if (attempt >= ATTEMPTS || (await isFree(address, ownerId))) throw error;
    }
  }
}
