"use client";

import { useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { formatBytes } from "@/components/dashboard/lib/units";
import { StatStrip } from "@/components/dashboard/StatStrip";
import { LiveCloud } from "@/components/icons/animated";
import {
  CodeGuide,
  type FrameworkGuide,
} from "@/features/dashboard/components/CodeGuide";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { ProjectPicker } from "@/features/dashboard/components/ProjectPicker";
import { ProjectKeys } from "@/features/dashboard/components/project-keys/ProjectKeys";
import { databaseAreaEyebrow } from "@/features/dashboard/constants/database-area";
import { useApiResource } from "@/features/dashboard/lib/api-resource";
import type { StorageUsage } from "@/features/dashboard/types/storage.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { FileBrowser } from "./FileBrowser";

/** The same steps, imported from the framework's own package. */
const guide = (
  name: string,
  sdk: string,
  from: string,
  root: string,
): FrameworkGuide => ({
  name,
  install: `bun add ${sdk}`,
  steps: [
    {
      label: "1. Your server",
      file: `${root}app/api/upload/route.ts`,
      code: `import { createStorage } from "${from}";

const storage = createStorage(); // reads MULTIVRS_PROJECT_KEY

// Runs before each upload. Throw to refuse it.
export const POST = storage.handleUpload(async ({ contentType, size }) => {
  const user = await requireUser(); // your own sign-in check
  if (!contentType.startsWith("image/")) throw new Error("Images only");
  if (size > 5_000_000) throw new Error("Up to 5 MB");
  return { pathname: \`avatars/\${user.id}\`, overwrite: true };
});`,
    },
    {
      label: "2. Your page",
      file: `${root}components/AvatarInput.tsx`,
      code: `"use client";
import { upload } from "${from}/client";

export function AvatarInput() {
  return (
    <input
      type="file"
      onChange={async ({ target }) => {
        const file = target.files?.[0];
        if (file) await upload(file, { endpoint: "/api/upload" });
      }}
    />
  );
}`,
    },
    {
      label: "3. Use a file",
      file: "any file on your server",
      code: `const { url } = await storage.url("avatars/42");

const { files } = await storage.list({ prefix: "avatars/" });
await storage.put("reports/july.csv", csv, { visibility: "private" });
await storage.delete("avatars/42");`,
    },
  ],
});

const GUIDES = [
  guide(
    "swift-rust",
    "@multivrs/swift-rust",
    "@multivrs/swift-rust/storage",
    "src/",
  ),
  guide("Next.js", "@multivrs/nextjs", "@multivrs/nextjs/storage", ""),
  guide("Other JavaScript", "@multivrs/storage", "@multivrs/storage", "src/"),
];

/** Files an app and its users keep, a project at a time. */
export function StoragePage({
  configured,
  projects,
  scope,
}: {
  /** False where no file storage is set up, e.g. a fresh environment. */
  configured: boolean;
  projects: DomainProjectOption[];
  scope: string;
}) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  return (
    <PageBody>
      <DashboardPageHeader
        actions={
          projects.length > 1 ? (
            <ProjectPicker
              onChange={setProjectId}
              projects={projects}
              value={projectId}
            />
          ) : null
        }
        description="Files your app and its users upload, served from close to whoever opens them."
        eyebrow={databaseAreaEyebrow(scope)}
        title="Storage"
      />
      {!configured || !projectId ? (
        <DashCard>
          <EmptyState
            description={
              configured
                ? "Files belong to a project. Create one and they'll show here."
                : "There's no file storage connected to this environment yet."
            }
            glyph={LiveCloud}
            title={
              configured ? "No projects yet" : "Storage isn't connected here"
            }
          />
        </DashCard>
      ) : (
        <ProjectStorage key={projectId} projectId={projectId} />
      )}
    </PageBody>
  );
}

function ProjectStorage({ projectId }: { projectId: string }) {
  const { data: usage, reload } = useApiResource<StorageUsage>(
    `/api/projects/${projectId}/files/usage`,
    "The totals didn't load",
  );
  const full =
    usage !== null &&
    usage.includedBytes !== null &&
    usage.usedBytes >= usage.includedBytes;
  return (
    <>
      <StatStrip
        stats={[
          {
            label: "Stored",
            value: usage ? formatBytes(usage.usedBytes) : "–",
            hint: usage?.includedBytes
              ? `of ${Math.round(usage.includedBytes / 1024 ** 3)} GB, all projects together`
              : "all projects together",
            tone: full && !usage.paysForExtra ? "danger" : "default",
          },
          {
            label: "Files",
            value: usage ? usage.files.toLocaleString("en") : "–",
            hint: "up to 5 GB each",
          },
          {
            label: "Beyond that",
            value: usage?.paysForExtra ? "$0.04 per GB" : "Off",
            hint: usage?.paysForExtra
              ? "a month"
              : "uploads stop at the limit; files stay",
          },
        ]}
      />
      <FileBrowser onChange={reload} projectId={projectId} />
      <CodeGuide
        description="The file goes straight from their browser to storage."
        guides={GUIDES}
        title="Let your users upload"
      >
        Put a project key in your server's variables as{" "}
        <code className="font-geist-mono text-foreground">
          MULTIVRS_PROJECT_KEY
        </code>
        .
      </CodeGuide>
      <ProjectKeys projectId={projectId} />
    </>
  );
}
