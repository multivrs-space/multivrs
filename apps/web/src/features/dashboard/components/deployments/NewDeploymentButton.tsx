"use client";

import { use, useState } from "react";
import { LiveRocket } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { NewDeploymentDialog } from "@/features/dashboard/components/deployments/NewDeploymentDialog";
import type { NewDeploymentOptions } from "@/lib/deployments/new-deployment";

/** The Deployments page's New deployment action; nothing when it can't deploy. */
export function NewDeploymentButton({
  options,
  deploymentsHref,
}: {
  options: Promise<NewDeploymentOptions | null>;
  deploymentsHref: string;
}) {
  const resolved = use(options);
  const [open, setOpen] = useState(false);
  if (!resolved) return null;
  return (
    <>
      <Button
        data-icon-trigger
        onClick={() => setOpen(true)}
        size="sm"
        variant="hero"
      >
        <LiveRocket strokeWidth={1.75} />
        New deployment
      </Button>
      <NewDeploymentDialog
        deploymentsHref={deploymentsHref}
        onOpenChange={setOpen}
        open={open}
        options={resolved}
      />
    </>
  );
}
