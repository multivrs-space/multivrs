"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LiveBoxes } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { authProviderName } from "./AuthProviderMark";
import { authRequest } from "./auth-api";

/** Puts this environment's settings on the other one. */
export function AuthCopySettings({ app }: { app: AuthAppDetail }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const to = app.environment === "production" ? "Development" : "Production";

  async function copy() {
    setBusy(true);
    try {
      const { skipped } = await authRequest<{ skipped: string[] }>(
        `/${app.id}/settings/copy`,
        "The settings weren't copied",
        { method: "POST" },
      );
      const names = skipped.map(authProviderName);
      toast.success(
        names.length
          ? `Copied. ${names.join(" and ")} stayed off in ${to}: add credentials there first.`
          : `${to} now has these settings`,
      );
      setAsking(false);
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The settings weren't copied"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="copy-settings">
      <SettingsCardBody
        description={`Sign-in methods, who can join, branding, emails, wording, terms and sessions. Users, keys, redirect URLs, webhooks, your domain, your mail server and social sign-in credentials stay where they are.`}
        icon={LiveBoxes}
        title={`Copy settings to ${to}`}
      />
      <SettingsCardFooter
        action={
          <Button
            disabled={busy}
            onClick={() => setAsking(true)}
            size="sm"
            variant="raised"
          >
            Copy to {to}
          </Button>
        }
        helperText={`Replaces what ${to} has now.`}
      />
      <ConfirmDialog
        busy={busy}
        confirmLabel={`Copy to ${to}`}
        description={
          to === "Production"
            ? "Your real users see the change straight away."
            : "What you've changed in Development is replaced."
        }
        onConfirm={() => void copy()}
        onOpenChange={setAsking}
        open={asking}
        title={`Replace ${to}'s settings?`}
      />
    </SettingsCard>
  );
}
