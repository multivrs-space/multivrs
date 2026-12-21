"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import type { DatabaseDetail } from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import { databaseRequest } from "./database-status";

/** Offers to move a free database, once its account has the add-on. */
export function DatabaseMove({ database }: { database: DatabaseDetail }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  async function move() {
    setBusy(true);
    try {
      await databaseRequest(`${database.id}/move`, "The move didn't start");
      setAsking(false);
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The move didn't start"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-tile border border-primary/25 bg-primary/[0.05] p-4 text-[13px] leading-relaxed">
      <div className="min-w-0 max-w-2xl">
        <p className="font-medium">
          This is still a free database, with 1 GB and no backups.
        </p>
        <p className="mt-0.5 text-muted-foreground">
          Your account has Multivrs Database. Move it to get 10 GB and nightly
          backups.
        </p>
      </div>
      <Button onClick={() => setAsking(true)} size="sm" variant="raised">
        Move database
      </Button>
      <ConfirmDialog
        busy={busy}
        confirmLabel="Move"
        description={`${database.name} is offline while it moves, usually a few minutes if you keep the page open, with its Development side if it has one. Its host changes: ${
          database.environmentKey && database.project
            ? `${database.project.name}'s ${database.environmentKey} variable is updated for you, and you redeploy to use it.`
            : "update the connection string wherever you use it."
        }`}
        onConfirm={() => void move()}
        onOpenChange={setAsking}
        open={asking}
        title={`Move ${database.name}?`}
      />
    </div>
  );
}
