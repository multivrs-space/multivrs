"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  AuthWebhook,
  AuthWebhookDelivery,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { authRequest, useAuthResource } from "./auth-api";
import { SecretKeyReveal } from "./SecretKeyReveal";

function outcome(delivery: AuthWebhookDelivery): {
  text: string;
  tone: string;
} {
  if (delivery.delivered_at) {
    return {
      text: `Arrived (${delivery.last_status})`,
      tone: "text-emerald-700 dark:text-emerald-300",
    };
  }
  if (!delivery.last_status && !delivery.last_error) {
    return { text: "Sending", tone: "text-muted-foreground" };
  }
  const why = delivery.last_status
    ? `Answered ${delivery.last_status}.`
    : delivery.last_error;
  return {
    text: delivery.next_attempt_at
      ? `${why} We'll try again.`
      : `${why} We stopped after ${delivery.attempts} ${delivery.attempts === 1 ? "try" : "tries"}.`,
    tone: "text-rose-700 dark:text-rose-300",
  };
}

/** One webhook: its secret, and what we sent it. */
export function AuthWebhookSheet({
  appId,
  webhook,
  onClose,
  onEdit,
  onRemove,
}: {
  appId: string;
  webhook: AuthWebhook;
  onClose: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const base = `/${appId}/webhooks/${webhook.id}`;
  const { data, error, loading, reload } = useAuthResource<
    AuthWebhookDelivery[]
  >(`${base}/deliveries`, "The deliveries didn't load");
  const [secret, setSecret] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>, fallback: string) {
    setBusy(true);
    try {
      await work();
    } catch (failure) {
      toast.error(readableError(failure, fallback));
    } finally {
      setBusy(false);
    }
  }

  const send = (path: string, done: string) =>
    run(async () => {
      await authRequest(`${base}${path}`, "It wasn't sent", { method: "POST" });
      toast.success(done);
      // Sending takes a moment; by then the answer is usually in.
      setTimeout(reload, 2000);
    }, "It wasn't sent");

  const readSecret = (method: "GET" | "POST") =>
    run(async () => {
      const found = await authRequest<{ secret: string }>(
        `${base}/secret`,
        "The secret didn't load",
        { method },
      );
      setSecret(found.secret);
      if (method === "POST") toast.success("The old secret no longer works");
    }, "The secret didn't load");

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-lg">
        <SheetHeader className="border-b border-hairline pr-12">
          <SheetTitle className="break-all font-geist-mono text-[13.5px]">
            {webhook.url}
          </SheetTitle>
          <SheetDescription>
            {webhook.events.length ? webhook.events.join(", ") : "Every event"}
            {webhook.enabled ? "" : " · Off"}
          </SheetDescription>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              disabled={busy || !webhook.enabled}
              onClick={() => void send("/test", "Test event sent")}
              size="xs"
              variant="raised"
            >
              Send a test
            </Button>
            <Button onClick={onEdit} size="xs" variant="raised">
              Edit
            </Button>
            <Button onClick={onRemove} size="xs" variant="danger">
              Delete
            </Button>
          </div>
        </SheetHeader>
        <section className="grid gap-3 border-b border-hairline p-4">
          <h3 className="text-[13px] font-medium">Signing secret</h3>
          {secret ? (
            <>
              <SecretKeyReveal value={secret} />
              <div className="flex items-center justify-between gap-3">
                <p className="text-[12px] text-muted-foreground">
                  Did it leak? A new one replaces it straight away.
                </p>
                <Button
                  disabled={busy}
                  onClick={() => void readSecret("POST")}
                  size="xs"
                  variant="danger"
                >
                  Replace
                </Button>
              </div>
            </>
          ) : (
            <Button
              className="justify-self-start"
              disabled={busy}
              onClick={() => void readSecret("GET")}
              size="xs"
              variant="raised"
            >
              Show secret
            </Button>
          )}
        </section>
        <section className="grid gap-3 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-medium">Latest events</h3>
            <Button
              disabled={loading}
              onClick={reload}
              size="xs"
              variant="quiet"
            >
              Refresh
            </Button>
          </div>
          {error ? (
            <p className="text-[13px] text-rose-700 dark:text-rose-300">
              {error}
            </p>
          ) : !data ? (
            <span className="skeleton block h-12 w-full rounded-tile" />
          ) : data.length ? (
            <ul className="divide-y divide-hairline rounded-tile border border-hairline">
              {data.map((delivery) => {
                const { text, tone } = outcome(delivery);
                const open = shown === delivery.id;
                return (
                  <li className="grid gap-2 px-3.5 py-2.5" key={delivery.id}>
                    <div className="flex items-start gap-3">
                      <button
                        aria-expanded={open}
                        className="min-w-0 flex-1 text-left"
                        onClick={() => setShown(open ? null : delivery.id)}
                        type="button"
                      >
                        <span className="block font-geist-mono text-[12.5px]">
                          {delivery.event}
                        </span>
                        <span className={cn("block text-[12px]", tone)}>
                          {text}
                        </span>
                      </button>
                      <span className="shrink-0 text-[12px] text-muted-foreground">
                        {relativeTime(delivery.created_at)}
                      </span>
                    </div>
                    {open ? (
                      <div className="grid gap-2">
                        <pre className="max-h-64 overflow-auto rounded-tile bg-foreground/[0.03] p-3 font-geist-mono text-[11.5px]">
                          {JSON.stringify(delivery.data, null, 2)}
                        </pre>
                        <Button
                          className="justify-self-start"
                          disabled={busy || !webhook.enabled}
                          onClick={() =>
                            void send(
                              `/deliveries/${delivery.id}/resend`,
                              "Sent again",
                            )
                          }
                          size="xs"
                          variant="raised"
                        >
                          Send again
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              Nothing sent yet. Send a test to see one arrive.
            </p>
          )}
        </section>
      </SheetContent>
    </Sheet>
  );
}
