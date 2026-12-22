"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LivePlus, LiveWebhook } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthAppDetail,
  AuthWebhook,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AuthWebhookDialog } from "./AuthWebhookDialog";
import { AuthWebhookSheet } from "./AuthWebhookSheet";
import { authRequest, useAuthResource } from "./auth-api";

/** Addresses of the customer's own that hear about their users. */
export function AuthWebhooks({ app }: { app: AuthAppDetail }) {
  const { data, error, reload } = useAuthResource<{
    data: AuthWebhook[];
    events: string[];
  }>(`/${app.id}/webhooks`, "The webhooks didn't load");
  const [editing, setEditing] = useState<AuthWebhook | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AuthWebhook | null>(null);
  const [busy, setBusy] = useState(false);
  const open = data?.data.find((webhook) => webhook.id === openId) ?? null;

  async function change(work: Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work;
      toast.success(done);
      reload();
      return true;
    } catch (failure) {
      toast.error(readableError(failure, "The webhook wasn't changed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="webhooks">
      <SettingsCardBody
        description="We send a signed POST request to your address the moment something happens, so your own database can keep up. If it doesn't answer, we try again for about a day."
        icon={LiveWebhook}
        title="Webhooks"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <span className="skeleton block h-14 w-full rounded-tile" />
        ) : data.data.length ? (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {data.data.map((webhook) => (
              <li
                className="flex min-w-0 items-center gap-3 py-2.5 pr-3 pl-3.5"
                key={webhook.id}
              >
                <button
                  className="min-w-0 flex-1 rounded-[6px] text-left outline-hidden focus-visible:ring-3 focus-visible:ring-ring/30"
                  onClick={() => setOpenId(webhook.id)}
                  type="button"
                >
                  <span className="block truncate font-geist-mono text-[12.5px]">
                    {webhook.url}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                    {webhook.events.length
                      ? webhook.events.join(", ")
                      : "Every event"}
                    {webhook.failing ? (
                      <span className="text-rose-700 dark:text-rose-300">
                        {` · ${webhook.failing} not arriving`}
                      </span>
                    ) : null}
                  </span>
                </button>
                <Switch
                  aria-label={`Send to ${webhook.url}`}
                  checked={webhook.enabled}
                  disabled={busy}
                  onCheckedChange={(enabled) =>
                    void change(
                      authRequest(
                        `/${app.id}/webhooks/${webhook.id}`,
                        "The webhook wasn't changed",
                        { body: { enabled }, method: "PATCH" },
                      ),
                      enabled ? "Webhook on" : "Webhook off",
                    )
                  }
                />
                <Button
                  onClick={() => setOpenId(webhook.id)}
                  size="xs"
                  variant="raised"
                >
                  Open
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            None yet. Add the address of a route in your app, such as
            https://example.com/api/webhooks/auth.
          </p>
        )}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <Button
            data-icon-trigger
            disabled={!data}
            onClick={() => setEditing("new")}
            size="sm"
            variant="raised"
          >
            <LivePlus strokeWidth={2} />
            Add webhook
          </Button>
        }
        helperText="Up to 10. Check each request with verifyWebhook from our packages, or any Standard Webhooks library."
      />
      {editing && data ? (
        <AuthWebhookDialog
          appId={app.id}
          events={data.events}
          onClose={() => {
            setEditing(null);
            reload();
          }}
          webhook={editing === "new" ? null : editing}
        />
      ) : null}
      {open ? (
        <AuthWebhookSheet
          appId={app.id}
          onClose={() => {
            setOpenId(null);
            reload();
          }}
          onEdit={() => setEditing(open)}
          onRemove={() => setRemoving(open)}
          webhook={open}
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Delete webhook"
        description="We stop sending to it straight away, including events still waiting to be tried again."
        onConfirm={() => {
          if (!removing) return;
          void change(
            authRequest(
              `/${app.id}/webhooks/${removing.id}`,
              "The webhook wasn't deleted",
              { method: "DELETE" },
            ),
            "Webhook deleted",
          ).then((gone) => {
            if (!gone) return;
            setRemoving(null);
            setOpenId(null);
          });
        }}
        onOpenChange={(shown) => {
          if (!shown) setRemoving(null);
        }}
        open={removing !== null}
        title="Delete this webhook?"
      />
    </SettingsCard>
  );
}
