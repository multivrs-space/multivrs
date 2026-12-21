"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveGitBranch } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type {
  DashboardDatabase,
  DatabaseDetail,
  DatabaseEnvironment,
} from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import { databaseRequest } from "./database-status";

/** Moves between a database's two environments, staying on the same page. */
export function DatabaseEnvironmentSwitch({
  database,
  backHref,
}: {
  database: DatabaseDetail;
  backHref: string;
}) {
  const router = useRouter();
  const view = useSearchParams().get("view");
  const [moving, startMoving] = useTransition();
  const [asking, setAsking] = useState(false);
  const [copyTables, setCopyTables] = useState(database.canCopyTables);
  const [busy, setBusy] = useState(false);
  const other: DatabaseEnvironment =
    database.environment === "production" ? "development" : "production";

  function open(id: string) {
    startMoving(() => {
      router.push(`${backHref}/${id}${view ? `?view=${view}` : ""}`);
    });
  }

  async function create() {
    setBusy(true);
    try {
      const made = await databaseRequest<DashboardDatabase>(
        `${database.id}/development`,
        "Development wasn't added",
        { copyTables },
      );
      setAsking(false);
      open(made.id);
    } catch (error) {
      toast.error(readableError(error, "Development wasn't added"));
    } finally {
      setBusy(false);
    }
  }

  // Someone who can't add the missing one has nothing to switch to.
  if (!database.siblingId && !database.canEdit) return null;

  return (
    <>
      <SegmentedControl
        aria-label="Environment"
        onChange={(next) => {
          if (next === database.environment || moving) return;
          if (database.siblingId) open(database.siblingId);
          else setAsking(true);
        }}
        options={[
          { label: "Production", value: "production" },
          { label: "Development", value: "development" },
        ]}
        value={moving ? other : database.environment}
      />
      <Dialog onOpenChange={setAsking} open={asking}>
        <DialogContent className={DASH_DIALOG}>
          <div className="grid min-w-0 gap-5">
            <DashDialogHeader
              description={`A second database for building and testing, with its own connection string. Nothing done there touches ${database.name}'s real data.`}
              icon={LiveGitBranch}
              title="Add Development"
            />
            {database.canCopyTables ? (
              <div className="flex items-start justify-between gap-4 rounded-tile border border-border/60 p-3.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">
                    Copy Production's tables
                  </p>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    Tables, columns and indexes, but none of the rows. Off
                    starts it empty.
                  </p>
                </div>
                <Switch
                  aria-label="Copy Production's tables"
                  checked={copyTables}
                  onCheckedChange={setCopyTables}
                />
              </div>
            ) : null}
            <p className="text-[12.5px] text-muted-foreground">
              It shares this database's storage, so it costs nothing extra.
            </p>
            <DialogFooter className="gap-2">
              <Button
                disabled={busy}
                onClick={() => setAsking(false)}
                size="sm"
                variant="quiet"
              >
                Cancel
              </Button>
              <Button
                disabled={busy}
                onClick={() => void create()}
                size="sm"
                variant="hero"
              >
                {busy ? "Adding…" : "Add Development"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
