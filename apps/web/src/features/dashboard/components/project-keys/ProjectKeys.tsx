"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LiveKeyRound, LivePlus } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { ProjectKeyData } from "@/features/dashboard/types/storage.types";
import { readableError } from "@/lib/api/request.client";
import { NewProjectKeyDialog } from "./NewProjectKeyDialog";

/** The secret keys a project's own server uses for files and realtime. */
export function ProjectKeys({ projectId }: { projectId: string }) {
  const path = `/api/projects/${projectId}/keys`;
  const { data, error, reload } = useApiResource<ProjectKeyData[]>(
    path,
    "The keys didn't load",
  );
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<ProjectKeyData | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!removing) return;
    setBusy(true);
    try {
      await apiRequest(`${path}/${removing.id}`, "The key wasn't deleted", {
        method: "DELETE",
      });
      toast.success(`${removing.name} no longer works`);
      setRemoving(null);
      reload();
    } catch (failure) {
      toast.error(readableError(failure, "The key wasn't deleted"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="keys">
      <SettingsCardBody
        description="Your server uses one for this project's files and realtime. Never put it in a browser or a public repository."
        icon={LiveKeyRound}
        title="Project keys"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <span className="skeleton block h-12 w-full rounded-tile" />
        ) : data.length ? (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {data.map((key) => (
              <li
                className="flex items-center gap-3 py-2 pr-2 pl-3.5"
                key={key.id}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{key.name}</p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    <code className="font-geist-mono">{key.hint}</code> ·{" "}
                    {key.lastUsedAt
                      ? `used ${relativeTime(key.lastUsedAt)}`
                      : "never used"}
                  </p>
                </div>
                <Button
                  onClick={() => setRemoving(key)}
                  size="xs"
                  variant="danger"
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            No keys yet. Make one to use this from your app.
          </p>
        )}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <Button
            data-icon-trigger
            onClick={() => setCreating(true)}
            size="sm"
            variant="raised"
          >
            <LivePlus strokeWidth={2} />
            New key
          </Button>
        }
        helperText="Only the last characters are kept; we can't show a key twice."
      />
      {creating ? (
        <NewProjectKeyDialog
          onClose={() => {
            setCreating(false);
            reload();
          }}
          path={path}
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Delete key"
        description="Any server still using it stops working straight away, until it has another key."
        onConfirm={() => void remove()}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        open={removing !== null}
        title={`Delete ${removing?.name ?? "this key"}?`}
      />
    </SettingsCard>
  );
}
