"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LiveKeyRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SecretKeyReveal } from "@/features/dashboard/components/auth-apps/SecretKeyReveal";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import { readableError } from "@/lib/api/request.client";

/** Make a project key, and show it the one time it can be seen. */
export function NewProjectKeyDialog({
  onClose,
  path,
}: {
  onClose: () => void;
  path: string;
}) {
  const [name, setName] = useState("Server");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      const { key } = await apiRequest<{ key: string }>(
        path,
        "The key wasn't made",
        { body: { name }, method: "POST" },
      );
      setMade(key);
    } catch (error) {
      toast.error(readableError(error, "The key wasn't made"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className={DASH_DIALOG}>
        <DashDialogHeader
          description={
            made
              ? "Copy it now into your project's variables. It can't be shown again."
              : "Name it after where it will be used, so you know which to delete one day."
          }
          icon={LiveKeyRound}
          title={made ? "Your new key" : "New project key"}
        />
        {made ? (
          <>
            <SecretKeyReveal value={`MULTIVRS_PROJECT_KEY=${made}`} />
            <DialogFooter>
              <Button onClick={onClose} size="sm" variant="hero">
                I've copied it
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form className="grid gap-5" onSubmit={create}>
            <Input
              aria-label="Name"
              autoComplete="off"
              className={DASH_FIELD}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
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
                {busy ? "Making…" : "Make key"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
