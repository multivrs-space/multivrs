"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { LiveNetwork } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";

const ASK = {
  secret: {
    title: "Replace the secret key?",
    confirm: "Replace key",
    description:
      "Servers using the old one stop working within half a minute, until they have the new one.",
  },
  off: {
    title: "Turn off the API?",
    confirm: "Turn off",
    description:
      "Both keys stop working within half a minute. Your rules are kept, but turning it on again makes new keys.",
  },
} as const;

/** Where the API is, and the two keys that open it. */
export function ApiKeys({
  api,
  busy,
  onDisable,
  onReplaceSecret,
}: {
  api: DatabaseApi;
  busy: boolean;
  onDisable: () => Promise<boolean>;
  onReplaceSecret: () => Promise<boolean>;
}) {
  const [asking, setAsking] = useState<keyof typeof ASK | null>(null);
  const question = ASK[asking ?? "off"];

  async function confirm() {
    const done = await (asking === "secret" ? onReplaceSecret() : onDisable());
    if (done) setAsking(null);
  }

  return (
    <SettingsCard id="keys">
      <SettingsCardBody
        description="The public key is safe in a page: it only gets what your rules allow. The secret key gets everything."
        icon={LiveNetwork}
        title="Address and keys"
      >
        <dl className="grid gap-1">
          {[
            ["Address", api.url],
            ["Public key", api.publicKey],
          ].map(([label, value]) => (
            <div
              className="-mx-3 flex min-w-0 items-center justify-between gap-2 rounded-tile px-3 py-2 hover:bg-foreground/[0.03]"
              key={label}
            >
              <div className="min-w-0">
                <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
                <dd className="truncate font-geist-mono text-[13px]">
                  {value}
                </dd>
              </div>
              <CopyButton className="shrink-0" text={value ?? ""} />
            </div>
          ))}
          <div className="-mx-3 flex min-w-0 items-center justify-between gap-2 px-3 py-2">
            <div className="min-w-0">
              <dt className="text-[11.5px] text-muted-foreground">
                Secret key
              </dt>
              <dd className="truncate font-geist-mono text-[13px]">
                {api.secretKeyHint}
              </dd>
            </div>
            {api.canEdit ? (
              <Button
                onClick={() => setAsking("secret")}
                size="xs"
                variant="raised"
              >
                Replace
              </Button>
            ) : null}
          </div>
        </dl>
      </SettingsCardBody>
      {api.canEdit ? (
        <SettingsCardFooter
          action={
            <Button onClick={() => setAsking("off")} size="sm" variant="danger">
              Turn off
            </Button>
          }
          helperText="Up to 1,000 requests a second, and 1,000 rows in each."
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel={question.confirm}
        description={question.description}
        onConfirm={() => void confirm()}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        open={asking !== null}
        title={question.title}
      />
    </SettingsCard>
  );
}
