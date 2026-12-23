"use client";

import { useState } from "react";
import { LiveScrollText } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  SettingsCard,
  SettingsCardBody,
} from "@/features/dashboard/components/settings/SettingsCard";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { AuthLogStream } from "@/features/dashboard/types/auth-app.types";
import { AuthEndpointDialog } from "./AuthEndpointDialog";
import { AuthField } from "./AuthField";
import { useAuthResource } from "./auth-api";

/** A copy of the app's log, sent on to a service of the customer's own. */
export function AuthLogExport({ appId }: { appId: string }) {
  const { data, error, reload } = useAuthResource<{
    stream: AuthLogStream | null;
  }>(`/${appId}/log-stream`, "Log export didn't load");
  const [open, setOpen] = useState(false);
  const stream = data?.stream ?? null;

  return (
    <SettingsCard id="log-export">
      <SettingsCardBody
        aside={
          <Button
            disabled={!data}
            onClick={() => setOpen(true)}
            size="sm"
            variant="raised"
          >
            {stream ? "Open" : "Set up"}
          </Button>
        }
        description="Every new line goes to an address of yours within seconds, in order, so your own log service has all of it."
        icon={LiveScrollText}
        title="Send a copy to your own service"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : stream ? (
          <div className="rounded-tile border border-hairline px-3.5 py-2.5">
            <p className="truncate font-geist-mono text-[12.5px]">
              {stream.url}
            </p>
            <p className="mt-0.5 text-[12px] text-muted-foreground">
              {[
                stream.enabled ? null : "Off",
                stream.last_sent_at
                  ? `Last sent ${relativeTime(stream.last_sent_at)}`
                  : "Nothing sent yet",
                stream.waiting
                  ? `${stream.waiting >= 10_000 ? "Over 10,000" : stream.waiting} waiting`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {stream.last_error ? (
              <p className="text-[12px] text-rose-700 dark:text-rose-300">
                {stream.last_error} We'll try again; nothing is lost.
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsCardBody>
      {open ? (
        <StreamDialog
          appId={appId}
          onChanged={reload}
          onClose={() => setOpen(false)}
          stream={stream}
        />
      ) : null}
    </SettingsCard>
  );
}

function StreamDialog({
  appId,
  stream,
  onClose,
  onChanged,
}: {
  appId: string;
  stream: AuthLogStream | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [enabled, setEnabled] = useState(stream?.enabled ?? true);
  const [fromStart, setFromStart] = useState(false);
  // Null until someone types: the saved one is never shown.
  const [authorization, setAuthorization] = useState<string | null>(null);
  return (
    <AuthEndpointDialog
      body={{
        authorization: authorization ?? undefined,
        enabled,
        from_start: fromStart || undefined,
      }}
      description="We send up to 500 lines at a time as a JSON list. Most log services take that at an address of theirs; on your own server, check it with verifyLogs."
      icon={LiveScrollText}
      onChanged={onChanged}
      onClose={onClose}
      path={`/${appId}/log-stream`}
      placeholder="https://logs.example.com/ingest"
      saved={stream}
      secretName="LOG_EXPORT_SECRET"
      testResult={(answer) => {
        const said = answer as { ok: boolean; error?: string };
        return said.ok
          ? { good: true, text: "It works. We sent one line called “test”." }
          : { good: false, text: said.error ?? "It didn't work." };
      }}
      title="Log export"
    >
      <AuthField
        hint={
          stream?.has_authorization
            ? "One is saved. Type a new one to replace it."
            : "Sent as the Authorization header, if the service asks for a key."
        }
        id="stream-authorization"
        label="Authorization"
        maxLength={2000}
        mono
        onChange={setAuthorization}
        optional
        placeholder="Bearer …"
        type="password"
        value={authorization ?? ""}
      />
      <div className="grid gap-2.5 text-[13px]">
        <label
          className="flex cursor-pointer items-center gap-2.5"
          htmlFor="stream-enabled"
        >
          <Checkbox
            id="stream-enabled"
            checked={enabled}
            onCheckedChange={(on) => setEnabled(on === true)}
          />
          Keep sending
        </label>
        <label
          className="flex cursor-pointer items-center gap-2.5"
          htmlFor="stream-from-start"
        >
          <Checkbox
            id="stream-from-start"
            checked={fromStart}
            onCheckedChange={(on) => setFromStart(on === true)}
          />
          {stream
            ? "Send the whole log again"
            : "Send what's already in the log too"}
        </label>
      </div>
    </AuthEndpointDialog>
  );
}
