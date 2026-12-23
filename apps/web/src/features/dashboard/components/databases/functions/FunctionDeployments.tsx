"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { Spinner } from "@/components/dashboard/Spinner";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveRocket } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { PastDeployment } from "@/features/dashboard/types/database-functions.types";
import { readableError } from "@/lib/api/request.client";

/** What was deployed before, to go back to. */
export function FunctionDeployments({
  canEdit,
  onChanged,
  path,
}: {
  canEdit: boolean;
  onChanged: () => void;
  path: string;
}) {
  const { data, error, reload } = useApiResource<PastDeployment[]>(
    `${path}/deployments`,
    "The deployments didn't load",
  );
  const [to, setTo] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  async function goBack() {
    setBusy(true);
    try {
      await apiRequest(`${path}/deployments`, "It wasn't changed", {
        body: { id: to },
        method: "POST",
      });
      toast.success(`Number ${to} is running again`);
      setTo(null);
      reload();
      onChanged();
    } catch (failure) {
      toast.error(readableError(failure, "It wasn't changed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DashCard>
      <DashCardHeader
        description="Going back takes a second, and your data stays as it is."
        icon={LiveRocket}
        title="Deployments"
      />
      {error ? (
        <p className="p-5 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : !data ? (
        <div className="grid min-h-32 place-items-center">
          <Spinner />
        </div>
      ) : data.length ? (
        <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
          {data.map((one) => (
            <li
              className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-[13px]"
              key={one.id}
            >
              <span className="w-10 font-geist-mono text-[12.5px]">
                {one.id}
              </span>
              <span className="min-w-0 flex-1">
                {one.functions} function{one.functions === 1 ? "" : "s"}
                <span className="block text-[11.5px] text-muted-foreground">
                  {relativeTime(one.at)}
                  {one.by ? ` by ${one.by}` : ""}
                </span>
              </span>
              {one.active ? (
                <StatusOrb label="Running now" pill tone="ready" />
              ) : canEdit ? (
                <Button
                  onClick={() => setTo(one.id)}
                  size="xs"
                  type="button"
                  variant="raised"
                >
                  Go back to this
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5 text-[13px] text-muted-foreground">
          Nothing was deployed yet.
        </p>
      )}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Go back"
        description="Its functions and schedule replace the ones running now, for everyone at once. Collections keep the schemas they have."
        onConfirm={() => void goBack()}
        onOpenChange={(open) => !open && setTo(null)}
        open={to !== null}
        title={`Run number ${to ?? ""} again?`}
      />
    </DashCard>
  );
}
