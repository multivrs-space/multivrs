"use client";

import type { FrameworkId } from "@multivrs/config";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  frameworkDetectionSchema,
  type GitHubRepository,
  type MonorepoDetection,
  monorepoDetectionSchema,
} from "@/lib/schemas/github.schemas";

/** Parallel detections; each costs the user a few GitHub API calls. */
const CONCURRENCY = 4;
const STORAGE_PREFIX = "multivrs:stack:";

/** What a repository holds: its framework, and its apps when it's a monorepo. */
export interface RepositoryStack {
  framework: FrameworkId | null;
  monorepo: MonorepoDetection | null;
}

type Stacks = Record<string, RepositoryStack>;

const storedSchema = z.object({
  framework: frameworkDetectionSchema.shape.framework,
  monorepo: monorepoDetectionSchema.nullable(),
});

/** Session cache keyed by the repository's last update, so pushes re-detect. */
function storageKey(repository: GitHubRepository): string {
  return `${STORAGE_PREFIX}${repository.full_name}@${repository.updated_at}`;
}

function readStored(repository: GitHubRepository): RepositoryStack | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey(repository));
    if (raw === null) return undefined;
    return storedSchema.parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function store(repository: GitHubRepository, stack: RepositoryStack) {
  try {
    sessionStorage.setItem(storageKey(repository), JSON.stringify(stack));
  } catch {
    // Storage can be full or blocked; detection simply runs again next visit.
  }
}

async function detect(
  repository: GitHubRepository,
  signal: AbortSignal,
): Promise<RepositoryStack | undefined> {
  const query = new URLSearchParams({
    owner: repository.owner.login,
    repo: repository.name,
    ref: repository.default_branch,
  });
  const response = await fetch(`/api/github/detect?${query.toString()}`, {
    signal,
  });
  // Failures stay unknown (language icon) and are retried next visit.
  if (!response.ok) return undefined;
  const { framework, monorepo } = frameworkDetectionSchema.parse(
    await response.json(),
  );
  return { framework, monorepo };
}

/**
 * Detects each repository's stack in the background, a few at a time, so the
 * list can show framework logos and monorepos. Unknown entries render with
 * the language icon until their detection lands.
 */
export function useRepositoryStacks(repositories: GitHubRepository[]) {
  const [stacks, setStacks] = useState<Stacks>({});
  useEffect(() => {
    const controller = new AbortController();
    const cached: Stacks = {};
    const queue: GitHubRepository[] = [];
    for (const repository of repositories) {
      const stored = readStored(repository);
      if (stored === undefined) queue.push(repository);
      else cached[repository.full_name] = stored;
    }
    setStacks(cached);
    async function worker() {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const repository = next;
        try {
          const stack = await detect(repository, controller.signal);
          if (stack === undefined) continue;
          store(repository, stack);
          setStacks((current) => ({
            ...current,
            [repository.full_name]: stack,
          }));
        } catch {
          if (controller.signal.aborted) return;
        }
      }
    }
    for (let index = 0; index < CONCURRENCY; index += 1) void worker();
    return () => controller.abort();
  }, [repositories]);
  return stacks;
}
