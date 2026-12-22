"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveHistory, LiveRefresh } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AuthTokens } from "./AuthTokens";
import { authRequest, useAuthSettings } from "./auth-api";

function days(value: string): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 365
    ? number
    : null;
}

/** How long sessions last, and the key their tokens are signed with. */
export function AuthSessions({ app }: { app: AuthAppDetail }) {
  return (
    <>
      <SessionLength app={app} />
      <AuthTokens app={app} />
      <SigningKey appId={app.id} />
    </>
  );
}

function SessionLength({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(app.settings.session);
  const [inactivity, setInactivity] = useState(String(stored.inactivity_days));
  const [max, setMax] = useState(String(stored.max_days));
  const inactivityDays = days(inactivity);
  const maxDays = days(max);
  const problem =
    inactivityDays === null || maxDays === null
      ? "Use whole days, from 1 to 365."
      : inactivityDays > maxDays
        ? "The first can't be longer than the second."
        : null;
  const changed =
    inactivityDays !== stored.inactivity_days || maxDays !== stored.max_days;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inactivityDays === null || maxDays === null) return;
    if (problem || !changed || busy) return;
    const saved = await save(
      { session: { inactivity_days: inactivityDays, max_days: maxDays } },
      "Session length saved",
    );
    if (saved) setStored(saved.session);
  }

  return (
    <SettingsCard id="session-length">
      <form onSubmit={submit}>
        <SettingsCardBody
          description="Shorter is safer on shared computers; longer means fewer sign-ins."
          icon={LiveHistory}
          title="Session length"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <DaysField
              hint="Coming back resets the clock."
              id="inactivity"
              label="Sign out after no activity for"
              onChange={setInactivity}
              value={inactivity}
            />
            <DaysField
              hint="However active they are."
              id="max"
              label="Always sign out after"
              onChange={setMax}
              value={max}
            />
          </div>
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={!changed || Boolean(problem) || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText={
            problem ? (
              <span className="text-destructive" role="alert">
                {problem}
              </span>
            ) : (
              "The full length applies to sign-ins from now on."
            )
          }
        />
      </form>
    </SettingsCard>
  );
}

function DaysField({
  id,
  label,
  hint,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid content-start gap-2">
      <label className="text-[13px] font-medium" htmlFor={id}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <Input
          aria-describedby={`${id}-hint`}
          className={`${DASH_FIELD} w-24`}
          id={id}
          inputMode="numeric"
          max={365}
          min={1}
          onChange={(event) => onChange(event.target.value)}
          type="number"
          value={value}
        />
        <span className="text-[13px] text-muted-foreground">days</span>
      </div>
      <p className="text-[12px] text-muted-foreground" id={`${id}-hint`}>
        {hint}
      </p>
    </div>
  );
}

function SigningKey({ appId }: { appId: string }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  async function rotate() {
    setBusy(true);
    try {
      await authRequest(`/${appId}/signing-key`, "The key wasn't rotated", {
        method: "POST",
      });
      toast.success("New sign-ins use a new key");
      setConfirm(false);
    } catch (error) {
      toast.error(readableError(error, "The key wasn't rotated"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="signing-key">
      <SettingsCardBody
        description="Your app receives a signed token that lasts 60 seconds and renews itself. Rotate the key that signs them on a schedule, or if you think it leaked. Nobody is signed out."
        icon={LiveRefresh}
        title="Token signing key"
      />
      <SettingsCardFooter
        action={
          <Button
            data-icon-trigger
            onClick={() => setConfirm(true)}
            size="sm"
            variant="raised"
          >
            Rotate key
          </Button>
        }
        helperText="Our package picks up the new key by itself."
      />
      <ConfirmDialog
        busy={busy}
        confirmLabel="Rotate key"
        description="New tokens are signed with a new key. Tokens already out stay valid until they expire. Code that saved a copy of the old public key needs the new one."
        onConfirm={() => void rotate()}
        onOpenChange={setConfirm}
        open={confirm}
        title="Rotate the signing key?"
      />
    </SettingsCard>
  );
}
