"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { LiveBoxes } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConnectChoice } from "@/features/dashboard/components/ConnectChoice";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import { toastConnections } from "@/features/dashboard/components/toast-connections";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { ProjectConnections } from "@/features/dashboard/types/project-connections.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainProjectOption } from "@/lib/services/domain.service";

const NO_PROJECT = "none";

/**
 * Choose the project something is in. Whether that also links it to the rest
 * of the project is asked first, and can be done later from here.
 */
export function ProjectChoiceCard({
  description,
  connects,
  helperText,
  path,
  projectId,
  projects,
}: {
  description: string;
  /** What connecting does; null when it can't be connected yet. */
  connects: string | null;
  /** Shown while it's about to move out of a project. */
  helperText?: string;
  /** Takes a PATCH with the new `projectId`. */
  path: string;
  projectId: string | null;
  projects: DomainProjectOption[];
}) {
  const router = useRouter();
  const current = projectId ?? NO_PROJECT;
  const [chosen, setChosen] = useState(current);
  const [busy, setBusy] = useState(false);
  const [connect, setConnect] = useState<boolean | null>(null);
  // Asking to connect it to the project it's already in.
  const [asking, setAsking] = useState(false);
  const changed = chosen !== current;
  const inProject = chosen !== NO_PROJECT;
  const question = inProject && connects && (changed || asking);

  async function save() {
    setBusy(true);
    try {
      const { connections } = await apiRequest<{
        connections: ProjectConnections | null;
      }>(path, "The project wasn't changed", {
        body: {
          connect: Boolean(question && connect),
          projectId: inProject ? chosen : null,
        },
        method: "PATCH",
      });
      toastConnections(
        changed ? "Project saved" : "All connected",
        connections,
      );
      setAsking(false);
      setConnect(null);
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The project wasn't changed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="project">
      <SettingsCardBody
        description={description}
        icon={LiveBoxes}
        title="Project"
      >
        <Select
          onValueChange={(next) => {
            setChosen(next);
            setConnect(null);
            setAsking(false);
          }}
          value={chosen}
        >
          <SelectTrigger
            aria-label="Project"
            className={`${DASH_FIELD} w-full max-w-md`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={DASH_MENU}>
            <SelectItem className={DASH_MENU_ITEM} value={NO_PROJECT}>
              No project
            </SelectItem>
            {projects.map((option) => (
              <SelectItem
                className={DASH_MENU_ITEM}
                key={option.id}
                value={option.id}
              >
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {question ? (
          <div className="mt-4 max-w-md">
            <ConnectChoice
              description={connects}
              onChange={(answer) => {
                setConnect(answer);
                // Already there, so No leaves nothing to save.
                if (!changed && !answer) setAsking(false);
              }}
              project={projects.find(({ id }) => id === chosen)?.name}
              value={connect}
            />
          </div>
        ) : null}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <div className="flex gap-2">
            {inProject && connects && !question ? (
              <Button
                onClick={() => {
                  setConnect(null);
                  setAsking(true);
                }}
                size="sm"
                variant="quiet"
              >
                Connect to project
              </Button>
            ) : null}
            <Button
              disabled={
                busy ||
                !(changed || asking) ||
                Boolean(question && connect === null)
              }
              onClick={() => void save()}
              size="sm"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        }
        helperText={changed && projectId ? helperText : undefined}
      />
    </SettingsCard>
  );
}
