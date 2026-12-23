"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveKeyRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type { FunctionVariable } from "@/features/dashboard/types/database-functions.types";
import { readableError } from "@/lib/api/request.client";

/** Settings and keys the functions read as `process.env.NAME`. */
export function FunctionVariables({
  canEdit,
  path,
}: {
  canEdit: boolean;
  path: string;
}) {
  const { data, error, reload } = useApiResource<FunctionVariable[]>(
    `${path}/variables`,
    "The variables didn't load",
  );
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(method: "PUT" | "DELETE", body: object, failed: string) {
    setBusy(true);
    try {
      await apiRequest(`${path}/variables`, failed, { body, method });
      reload();
      return true;
    } catch (failure) {
      toast.error(readableError(failure, failed));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const saved = await send(
      "PUT",
      { name: name.trim(), value },
      "The variable wasn't saved",
    );
    if (!saved) return;
    toast.success("Saved. Your functions have it from now on.");
    setName("");
    setValue("");
  }

  return (
    <DashCard>
      <DashCardHeader
        description="Functions read them as process.env.NAME. Pages never see them."
        icon={LiveKeyRound}
        title="Variables"
      />
      {canEdit ? (
        <form className="flex flex-wrap gap-2 p-5 pb-0" onSubmit={save}>
          <Input
            aria-label="Name"
            autoComplete="off"
            className={`${DASH_FIELD} w-full font-geist-mono sm:w-56`}
            onChange={(event) => setName(event.target.value)}
            placeholder="PAYMENTS_KEY"
            required
            spellCheck={false}
            value={name}
          />
          <Input
            aria-label="Value"
            autoComplete="off"
            className={`${DASH_FIELD} min-w-40 flex-1 font-geist-mono`}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Value"
            required
            spellCheck={false}
            value={value}
          />
          <Button disabled={busy} size="sm" type="submit" variant="hero">
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p className="p-5 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
        </p>
      ) : !data ? (
        <div className="grid min-h-32 place-items-center">
          <Spinner />
        </div>
      ) : data.length ? (
        <ul className="mt-5 divide-y divide-border/60 border-t border-border/60">
          {data.map((one) => (
            <li
              className="flex min-w-0 items-center gap-3 px-5 py-2 font-geist-mono text-[12.5px]"
              key={one.name}
            >
              <span className="w-2/5 shrink-0 truncate">{one.name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {shown === one.name ? one.value : "••••••••"}
              </span>
              {one.value === null ? null : (
                <>
                  <Button
                    aria-label={
                      shown === one.name ? "Hide the value" : "Show the value"
                    }
                    onClick={() =>
                      setShown(shown === one.name ? null : one.name)
                    }
                    size="icon-sm"
                    type="button"
                    variant="quiet"
                  >
                    {shown === one.name ? <EyeOff /> : <Eye />}
                  </Button>
                  <Button
                    onClick={() => setDeleting(one.name)}
                    size="xs"
                    type="button"
                    variant="quiet"
                  >
                    Delete
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5 text-[13px] text-muted-foreground">
          None yet. Put keys for other services here, not in your code.
        </p>
      )}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Delete"
        description="Functions that read it stop finding it at once."
        onConfirm={() =>
          void send(
            "DELETE",
            { name: deleting },
            "The variable wasn't deleted",
          ).then((done) => done && setDeleting(null))
        }
        onOpenChange={(open) => !open && setDeleting(null)}
        open={deleting !== null}
        title={`Delete ${deleting ?? ""}?`}
      />
    </DashCard>
  );
}
