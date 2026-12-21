"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveFingerprint } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { DashboardAuthApp } from "@/features/dashboard/types/auth-app.types";
import type { DatabaseEnvironment } from "@/features/dashboard/types/database.types";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";
import { readableError } from "@/lib/api/request.client";

type From = "none" | "auth" | "other";

/** Whose sign-ins the API believes, so rules can tell people apart. */
export function ApiSignInCard({
  api,
  authApps,
  environment,
  onSaved,
  path,
}: {
  api: DatabaseApi;
  authApps: DashboardAuthApp[];
  environment: DatabaseEnvironment;
  onSaved: () => void;
  path: string;
}) {
  // Development data goes with Development sign-ins.
  const apps = authApps.map((app) => ({
    // Names can repeat; the short address never does.
    name: `${app.name} (${app.slug})`,
    id:
      environment === "development" && app.development
        ? app.development.id
        : app.id,
  }));
  const current = apps.find((app) => app.id === api.signIn?.audience);
  const saved: From = current ? "auth" : api.signIn ? "other" : "none";
  const [from, setFrom] = useState<From>(saved);
  const [appId, setAppId] = useState(current?.id ?? apps[0]?.id ?? "");
  const [issuer, setIssuer] = useState(current ? "" : api.signIn?.issuer);
  const [audience, setAudience] = useState(current ? "" : api.signIn?.audience);
  const [busy, setBusy] = useState(false);
  const ready =
    from === "none" ||
    (from === "auth" ? Boolean(appId) : Boolean(issuer && audience));

  async function save() {
    setBusy(true);
    try {
      await apiRequest(`${path}/sign-in`, "The change wasn't saved", {
        body:
          from === "none"
            ? { none: true }
            : from === "auth"
              ? { authAppId: appId }
              : { audience, issuer },
        method: "PUT",
      });
      toast.success("Saved. It counts within half a minute.");
      onSaved();
    } catch (error) {
      toast.error(readableError(error, "The change wasn't saved"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="sign-in">
      <SettingsCardBody
        description="Rules like “only its owner” need to know who's asking. Choose where your app's people sign in."
        icon={LiveFingerprint}
        title="Whose sign-ins to trust"
      >
        <fieldset
          className="grid grid-cols-1 justify-items-start gap-4"
          disabled={!api.canEdit || busy}
        >
          <SegmentedControl
            aria-label="Where people sign in"
            className="max-w-full overflow-x-auto"
            onChange={setFrom}
            options={[
              { label: "Nowhere", value: "none" },
              { label: "Multivrs Auth", value: "auth" },
              { label: "Another service", value: "other" },
            ]}
            value={from}
          />
          {from === "auth" && apps.length ? (
            <Select
              onValueChange={(next) => next && setAppId(next)}
              value={appId}
            >
              <SelectTrigger
                aria-label="Auth app"
                className={`${DASH_FIELD} w-full max-w-sm`}
              >
                <SelectValue>
                  {apps.find((app) => app.id === appId)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent className={DASH_MENU}>
                {apps.map((app) => (
                  <SelectItem
                    className={DASH_MENU_ITEM}
                    key={app.id}
                    value={app.id}
                  >
                    {app.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : from === "auth" ? (
            <p className="text-[13px] text-muted-foreground">
              You have no Auth apps yet. Make one under Auth first.
            </p>
          ) : from === "other" ? (
            <div className="grid w-full max-w-lg gap-3">
              <Field
                hint="Any OpenID Connect service works."
                label="Issuer"
                onChange={setIssuer}
                placeholder="https://login.example.com"
                value={issuer ?? ""}
              />
              <Field
                hint="Usually your app's client ID there."
                label="Audience"
                onChange={setAudience}
                placeholder="my-app"
                value={audience ?? ""}
              />
            </div>
          ) : null}
        </fieldset>
      </SettingsCardBody>
      {api.canEdit ? (
        <SettingsCardFooter
          action={
            <Button
              disabled={busy || !ready}
              onClick={() => void save()}
              size="sm"
              variant="raised"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText="In a condition of your own, multivrs.user_id() is the person asking."
        />
      ) : null}
    </SettingsCard>
  );
}

function Field({
  hint,
  label,
  onChange,
  placeholder,
  value,
}: {
  hint: string;
  label: string;
  onChange: (value: string) => void;
  placeholder: string;
  value: string;
}) {
  const id = useId();
  return (
    <label
      className="grid gap-1.5 text-[12px] text-muted-foreground"
      htmlFor={id}
    >
      {label}
      <Input
        id={id}
        autoComplete="off"
        className={`${DASH_FIELD} font-geist-mono`}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
      {hint}
    </label>
  );
}
