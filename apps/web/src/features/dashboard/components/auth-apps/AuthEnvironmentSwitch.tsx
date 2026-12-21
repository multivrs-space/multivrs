"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveKeyRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import type {
  AuthAppDetail,
  AuthEnvironment,
  AuthEnvironmentKeys,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AuthVariables } from "./AuthVariables";
import { authRequest } from "./auth-api";

/** Moves between an app's two environments, staying on the same page. */
export function AuthEnvironmentSwitch({
  app,
  appsHref,
}: {
  app: AuthAppDetail;
  appsHref: string;
}) {
  const router = useRouter();
  const view = useSearchParams().get("view");
  const [moving, startMoving] = useTransition();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<AuthEnvironmentKeys | null>(null);
  const other: AuthEnvironment =
    app.environment === "production" ? "development" : "production";

  function open(id: string) {
    startMoving(() => {
      router.push(`${appsHref}/${id}${view ? `?view=${view}` : ""}`);
    });
  }

  async function create() {
    setBusy(true);
    try {
      setMade(
        await authRequest<AuthEnvironmentKeys>(
          `/${app.id}/development`,
          "Development wasn't added",
          { method: "POST" },
        ),
      );
    } catch (error) {
      toast.error(readableError(error, "Development wasn't added"));
    } finally {
      setBusy(false);
    }
  }

  // Someone who can't add the missing one has nothing to switch to.
  if (!app.siblingId && !app.canEdit) return null;

  return (
    <>
      <SegmentedControl
        aria-label="Environment"
        onChange={(next) => {
          if (next === app.environment || moving) return;
          if (app.siblingId) open(app.siblingId);
          else setAsking(true);
        }}
        options={[
          { label: "Production", value: "production" },
          { label: "Development", value: "development" },
        ]}
        value={moving ? other : app.environment}
      />
      <Dialog
        onOpenChange={(next) => {
          if (next) return;
          if (made) open(made.id);
          else setAsking(false);
        }}
        open={asking}
      >
        <DialogContent
          className={DASH_DIALOG}
          onInteractOutside={(event) => {
            // A stray click must not lose the only sight of the key.
            if (made) event.preventDefault();
          }}
        >
          <div className="grid min-w-0 gap-5">
            <DashDialogHeader
              description={
                made
                  ? "Put these in .env.local on your computer. The secret key isn't shown again."
                  : `${app.name} gets a second set of users, keys and settings for building and testing. Its real users aren't touched.`
              }
              icon={LiveKeyRound}
              title={made ? "Development is ready" : "Add Development"}
            />
            {made ? <AuthVariables keys={made} /> : null}
            <DialogFooter className="gap-2">
              {made ? (
                <Button
                  disabled={moving}
                  onClick={() => open(made.id)}
                  size="sm"
                  variant="hero"
                >
                  I've copied it, open Development
                </Button>
              ) : (
                <>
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
                </>
              )}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
