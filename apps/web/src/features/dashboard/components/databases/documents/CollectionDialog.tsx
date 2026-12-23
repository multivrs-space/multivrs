"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LiveBoxes } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import { readableError } from "@/lib/api/request.client";

/** Name a new collection. */
export function CollectionDialog({
  onClose,
  onMade,
  path,
}: {
  onClose: () => void;
  onMade: (name: string) => void;
  path: string;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function make(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await apiRequest(path, "The collection wasn't made", {
        body: { name: name.trim() },
        method: "POST",
      });
      onMade(name.trim());
      onClose();
    } catch (error) {
      toast.error(readableError(error, "The collection wasn't made"));
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className={DASH_DIALOG}>
        <form className="grid gap-4" onSubmit={make}>
          <DashDialogHeader
            description="It starts closed: only your server can reach it until you choose who else may."
            icon={LiveBoxes}
            title="New collection"
          />
          <Input
            aria-label="Name"
            autoFocus
            className={`${DASH_FIELD} font-geist-mono`}
            onChange={(event) => setName(event.target.value)}
            placeholder="notes"
            spellCheck={false}
            value={name}
          />
          <DialogFooter className="gap-2">
            <Button onClick={onClose} size="sm" type="button" variant="quiet">
              Cancel
            </Button>
            <Button
              disabled={busy || !name.trim()}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Making…" : "Make collection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
