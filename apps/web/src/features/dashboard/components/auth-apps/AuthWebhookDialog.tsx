"use client";

import { useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LiveWebhook } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AuthWebhook } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { authRequest } from "./auth-api";
import { SecretKeyReveal } from "./SecretKeyReveal";

const EVENT_LABELS: Record<string, string> = {
  "user.created": "Someone signs up",
  "user.updated": "Their details change",
  "user.deleted": "Their account is deleted",
  "user.guest_joined": "A guest signs in to an account",
  "session.created": "Someone signs in",
  "session.ended": "Someone signs out",
  "organization.created": "An organization is made",
  "organization.updated": "Its details change",
  "organization.deleted": "It's deleted",
  "organization.member_added": "Someone joins one",
  "organization.member_updated": "Their role changes",
  "organization.member_removed": "Someone leaves one",
};

/** Add a webhook, or change where one goes and what it hears. */
export function AuthWebhookDialog({
  appId,
  events,
  webhook,
  onClose,
}: {
  appId: string;
  /** Every event there is. */
  events: string[];
  webhook: AuthWebhook | null;
  onClose: () => void;
}) {
  const [url, setUrl] = useState(webhook?.url ?? "");
  const [chosen, setChosen] = useState<string[]>(
    webhook?.events.length ? webhook.events : events,
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !url.trim() || !chosen.length) return;
    setBusy(true);
    setProblem(null);
    // All of them means every event, new kinds included.
    const body = {
      events: chosen.length === events.length ? [] : chosen,
      url: url.trim(),
    };
    try {
      if (webhook) {
        await authRequest(
          `/${appId}/webhooks/${webhook.id}`,
          "The webhook wasn't saved",
          { body, method: "PATCH" },
        );
        onClose();
      } else {
        const made = await authRequest<{ secret: string }>(
          `/${appId}/webhooks`,
          "The webhook wasn't added",
          { body, method: "POST" },
        );
        setSecret(made.secret);
      }
    } catch (error) {
      setProblem(readableError(error, "The webhook wasn't saved"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <form className="grid min-w-0 gap-5" onSubmit={submit}>
          <DashDialogHeader
            description={
              secret
                ? "Save this signing secret on your server as MULTIVRS_AUTH_WEBHOOK_SECRET. It proves a request came from us. You can see it again on the webhook's page."
                : "A public https address on your server that accepts POST requests."
            }
            icon={LiveWebhook}
            title={
              secret
                ? "Webhook added"
                : webhook
                  ? "Edit webhook"
                  : "Add a webhook"
            }
          />
          {secret ? (
            <SecretKeyReveal value={secret} />
          ) : (
            <>
              <div className="grid gap-2">
                <Label htmlFor="webhook-url">Address</Label>
                <Input
                  aria-describedby={problem ? "webhook-problem" : undefined}
                  aria-invalid={Boolean(problem)}
                  autoComplete="off"
                  className={`${DASH_FIELD} font-geist-mono`}
                  id="webhook-url"
                  inputMode="url"
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setProblem(null);
                  }}
                  placeholder="https://example.com/api/webhooks/auth"
                  spellCheck={false}
                  value={url}
                />
                {problem ? (
                  <p
                    className="text-[12px] text-destructive"
                    id="webhook-problem"
                    role="alert"
                  >
                    {problem}
                  </p>
                ) : null}
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-[13px] font-medium">
                  Tell it when
                </legend>
                {events.map((name) => (
                  <label
                    className="flex cursor-pointer items-center gap-2.5 text-[13px]"
                    htmlFor={`event-${name}`}
                    key={name}
                  >
                    <Checkbox
                      checked={chosen.includes(name)}
                      id={`event-${name}`}
                      onCheckedChange={(on) =>
                        setChosen((current) =>
                          events.filter((other) =>
                            other === name
                              ? on === true
                              : current.includes(other),
                          ),
                        )
                      }
                    />
                    <span className="flex-1">{EVENT_LABELS[name] ?? name}</span>
                    <code className="font-geist-mono text-[11.5px] text-muted-foreground">
                      {name}
                    </code>
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <DialogFooter className="gap-2">
            {secret ? (
              <Button onClick={onClose} size="sm" type="button" variant="hero">
                Done
              </Button>
            ) : (
              <>
                <Button
                  disabled={busy}
                  onClick={onClose}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Cancel
                </Button>
                <Button
                  disabled={busy || !url.trim() || !chosen.length}
                  size="sm"
                  type="submit"
                  variant="hero"
                >
                  {busy ? "Saving…" : webhook ? "Save" : "Add webhook"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
