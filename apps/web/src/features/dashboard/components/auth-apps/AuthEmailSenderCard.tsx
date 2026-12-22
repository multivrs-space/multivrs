"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LiveSend } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { AuthEmailSender } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AuthField } from "./AuthField";
import { authRequest, useAuthResource } from "./auth-api";

/** The app's own mail server, so emails come from its own address. */
export function AuthEmailSenderCard({ appId }: { appId: string }) {
  const { data, error, reload } = useAuthResource<{
    sender: AuthEmailSender | null;
  }>(`/${appId}/sender`, "The mail server didn't load");
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState("");
  const sender = data?.sender ?? null;

  async function run(work: Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work;
      toast.success(done);
      return true;
    } catch (failure) {
      toast.error(readableError(failure, "That didn't work"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="email-sender">
      <SettingsCardBody
        description="We send your emails, from our address. Connect a mail server of yours to send them from your own; those don't count towards your plan."
        icon={LiveSend}
        title="Your own mail server"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <span className="skeleton block h-10 w-full rounded-tile" />
        ) : sender ? (
          <div className="grid gap-4">
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-medium">
                {sender.from_address}
              </p>
              <p className="truncate font-geist-mono text-[12px] text-muted-foreground">
                {sender.host}:{sender.port}
              </p>
            </div>
            {sender.failed_at ? (
              <p
                className="rounded-tile border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] text-amber-800 dark:text-amber-200"
                role="alert"
              >
                It refused an email {relativeTime(sender.failed_at)}, so we sent
                that one from our address. It said: {sender.failure}
              </p>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!to.trim() || busy) return;
                void run(
                  authRequest(`/${appId}/sender/test`, "The test wasn't sent", {
                    body: { to: to.trim() },
                    method: "POST",
                  }),
                  "Test sent",
                );
              }}
            >
              <Input
                aria-label="Send a test to"
                className={DASH_FIELD}
                onChange={(event) => setTo(event.target.value)}
                placeholder="you@example.com"
                type="email"
                value={to}
              />
              <Button
                disabled={busy || !to.trim()}
                size="sm"
                type="submit"
                variant="raised"
              >
                Send a test
              </Button>
            </form>
          </div>
        ) : null}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <div className="flex gap-2">
            {sender ? (
              <Button
                disabled={busy}
                onClick={() => setRemoving(true)}
                size="sm"
                variant="quiet"
              >
                Remove
              </Button>
            ) : null}
            <Button
              disabled={!data}
              onClick={() => setEditing(true)}
              size="sm"
              variant="raised"
            >
              {sender ? "Change" : "Connect"}
            </Button>
          </div>
        }
        helperText="If it's ever down, emails still arrive, from our address."
      />
      {editing ? (
        <SenderDialog
          appId={appId}
          onClose={(saved) => {
            setEditing(false);
            if (saved) reload();
          }}
          sender={sender}
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Remove"
        description="Emails come from our address again. Your mail server itself isn't touched."
        onConfirm={async () => {
          const done = await run(
            authRequest(`/${appId}/sender`, "It wasn't removed", {
              method: "DELETE",
            }),
            "Mail server removed",
          );
          if (!done) return;
          setRemoving(false);
          reload();
        }}
        onOpenChange={setRemoving}
        open={removing}
        title="Remove your mail server?"
      />
    </SettingsCard>
  );
}

function SenderDialog({
  appId,
  sender,
  onClose,
}: {
  appId: string;
  sender: AuthEmailSender | null;
  onClose: (saved: boolean) => void;
}) {
  const [host, setHost] = useState(sender?.host ?? "");
  const [port, setPort] = useState(String(sender?.port ?? 465));
  const [username, setUsername] = useState(sender?.username ?? "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(sender?.from_address ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await authRequest(`/${appId}/sender`, "The mail server wasn't saved", {
        body: {
          from_address: from.trim(),
          host: host.trim(),
          password: password || undefined,
          port: Number(port),
          username: username.trim(),
        },
        method: "PUT",
      });
      toast.success("Mail server saved. Send a test to be sure.");
      onClose(true);
    } catch (error) {
      setProblem(readableError(error, "The mail server wasn't saved"));
      setBusy(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <form className="grid min-w-0 gap-5" onSubmit={submit}>
          <DashDialogHeader
            description="Your email provider lists these under SMTP."
            icon={LiveSend}
            title="Your own mail server"
          />
          <AuthField
            id="sender-from"
            label="Emails come from"
            maxLength={320}
            onChange={setFrom}
            placeholder="hello@example.com"
            required
            type="email"
            value={from}
          />
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
            <AuthField
              id="sender-host"
              label="Server"
              maxLength={253}
              mono
              onChange={setHost}
              placeholder="smtp.example.com"
              required
              value={host}
            />
            <AuthField
              id="sender-port"
              label="Port"
              onChange={setPort}
              required
              type="number"
              value={port}
            />
          </div>
          <AuthField
            id="sender-username"
            label="Username"
            maxLength={300}
            mono
            onChange={setUsername}
            required
            value={username}
          />
          <AuthField
            hint={
              sender
                ? "Leave it empty to keep the saved one."
                : "Kept encrypted, and never shown again."
            }
            id="sender-password"
            label="Password"
            maxLength={1000}
            onChange={setPassword}
            required={!sender}
            type="password"
            value={password}
          />
          {problem ? (
            <p className="text-[12.5px] text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
          <DialogFooter className="gap-2">
            <Button
              disabled={busy}
              onClick={() => onClose(false)}
              size="sm"
              type="button"
              variant="quiet"
            >
              Cancel
            </Button>
            <Button disabled={busy} size="sm" type="submit" variant="hero">
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
