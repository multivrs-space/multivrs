"use client";

import { useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { StatStrip } from "@/components/dashboard/StatStrip";
import { LiveZap } from "@/components/icons/animated";
import {
  CodeGuide,
  type GuideStep,
} from "@/features/dashboard/components/CodeGuide";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { ProjectPicker } from "@/features/dashboard/components/ProjectPicker";
import { ProjectKeys } from "@/features/dashboard/components/project-keys/ProjectKeys";
import { useApiResource } from "@/features/dashboard/lib/api-resource";
import type { RealtimeUsage } from "@/features/dashboard/types/realtime.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { RealtimeConsole } from "./RealtimeConsole";

const STEPS: GuideStep[] = [
  {
    label: "1. Your server",
    file: "app/api/realtime/route.ts",
    code: `import { createRealtime } from "@multivrs/realtime";

const realtime = createRealtime(); // reads MULTIVRS_PROJECT_KEY

// Say who this is, and which channels are theirs.
export async function POST() {
  const user = await requireUser(); // your own sign-in check
  const pass = await realtime.createPass({
    user: user.name,
    listen: [\`user:\${user.id}\`],
    send: ["room:lobby"], // sending includes listening
  });
  return Response.json(pass);
}`,
  },
  {
    label: "2. Your page",
    file: "components/Lobby.tsx",
    code: `"use client";
import { connect } from "@multivrs/realtime/client";

const live = connect({ pass: "/api/realtime" });
const lobby = live.channel("room:lobby");

lobby.on("chat", ({ data, from }) => show(from?.user, data));
lobby.onMembers((members) => showWhoIsHere(members));

await lobby.setPresence({ typing: true });
await lobby.send("chat", "Hello!");`,
  },
  {
    label: "3. From your server",
    file: "any file on your server",
    code: `// After an order is paid, tell that person's open pages.
await realtime.send(\`user:\${order.userId}\`, "order.paid", {
  id: order.id,
});`,
  },
];

const compact = new Intl.NumberFormat("en", { notation: "compact" });

/** Live messages between an app's users, a project at a time. */
export function RealtimePage({
  configured,
  projects,
  scope,
  teamSlug,
}: {
  /** False where realtime isn't set up, e.g. a fresh environment. */
  configured: boolean;
  projects: DomainProjectOption[];
  scope: string;
  teamSlug: string;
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
        description="Messages that reach open pages the moment they're sent, and who else is here: chat, live cursors, notifications."
        eyebrow={scope === "~" ? `${teamSlug} · All projects` : scope}
        title="Realtime"
      />
      {!configured || !projectId ? (
        <DashCard>
          <EmptyState
            description={
              configured
                ? "Channels belong to a project. Create one to start."
                : "Realtime isn't connected to this environment yet."
            }
            glyph={LiveZap}
            title={
              configured ? "No projects yet" : "Realtime isn't connected here"
            }
          />
        </DashCard>
      ) : (
        <ProjectRealtime key={projectId} projectId={projectId} />
      )}
    </PageBody>
  );
}

function ProjectRealtime({ projectId }: { projectId: string }) {
  const { data: usage } = useApiResource<RealtimeUsage>(
    `/api/projects/${projectId}/realtime`,
    "The totals didn't load",
  );
  return (
    <>
      <StatStrip
        stats={[
          {
            label: "Messages this month",
            value: usage ? compact.format(usage.messages) : "–",
            hint: usage?.includedMessages
              ? `of ${compact.format(usage.includedMessages)}, counted hourly`
              : "counted hourly",
          },
          {
            label: "Connections at once",
            value: usage?.connections ?? "No limit",
            hint: "the most this project can have",
          },
          {
            label: "Beyond that",
            value: usage?.paysForExtra ? "$2.50 per million" : "Off",
            hint: usage?.paysForExtra
              ? "messages"
              : "new connections wait for next month",
          },
        ]}
      />
      <RealtimeConsole projectId={projectId} />
      <CodeGuide
        description="Your server says who may join what; pages connect by themselves."
        steps={STEPS}
        title="Use it in your app"
      >
        Put a project key in your server's variables as{" "}
        <code className="font-geist-mono text-foreground">
          MULTIVRS_PROJECT_KEY
        </code>
        . Sending counts as one message, plus one for everyone it reaches.
        Messages aren't kept: someone who isn't connected misses them, so save
        what matters in your database first.
      </CodeGuide>
      <ProjectKeys projectId={projectId} />
    </>
  );
}
