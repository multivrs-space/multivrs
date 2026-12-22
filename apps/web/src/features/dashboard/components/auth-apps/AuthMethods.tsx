"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import {
  LiveFingerprint,
  LiveLock,
  LiveMail,
  LiveShieldCheck,
  LiveUsersRound,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SettingsBadge } from "@/features/dashboard/components/settings/SettingsCard";
import {
  AUTH_PROVIDERS,
  type AuthAppDetail,
  type AuthAppSettings,
  type AuthProvider,
} from "@/features/dashboard/types/auth-app.types";
import type { AuthAppSettingsPatch } from "@/lib/schemas/auth-app.schemas";
import { DEFAULT_BRAND } from "./AuthBranding";
import { MethodGroup, MethodRow } from "./AuthMethodParts";
import { AuthProviderDialog } from "./AuthProviderDialog";
import { AUTH_PROVIDER_LABEL, AuthProviderMark } from "./AuthProviderMark";
import { AuthSignInPreview } from "./AuthSignInPreview";
import { useAuthSettings } from "./auth-api";

type Method = keyof AuthAppSettings["methods"];

/** Passkeys and usernames go with an account; these can make one. */
const MAKES_ACCOUNTS: Method[] = [
  "password",
  "email_code",
  "email_link",
  ...AUTH_PROVIDERS,
];

const TWO_FACTOR: Record<
  AuthAppSettings["two_factor"],
  { label: string; done: string; hint: string }
> = {
  off: {
    done: "Two-factor is off",
    hint: "Nobody new can turn it on. People who already have it on are still asked for their code.",
    label: "Off",
  },
  optional: {
    done: "People can choose two-factor",
    hint: "Each person can turn it on from their account page.",
    label: "Optional",
  },
  required: {
    done: "Everyone needs two-factor",
    hint: "Everyone sets it up before they reach your app. A passkey counts. People already signed in are asked the next time they sign in.",
    label: "Required",
  },
};

/** Every way to sign in, its own settings under it, and what people will see. */
export function AuthMethods({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [settings, setSettings] = useState(app.settings);
  const [setUp, setSetUp] = useState<AuthProvider | null>(null);
  const { methods, branding } = settings;
  const on = MAKES_ACCOUNTS.filter((method) => methods[method]).length;

  /** Show the change at once, then what was stored, or undo it. */
  async function change(
    patch: Pick<
      AuthAppSettingsPatch,
      | "methods"
      | "password"
      | "two_factor"
      | "email_link_same_browser"
      | "require_email_verification"
    >,
    done: string,
  ) {
    const before = settings;
    setSettings({
      ...settings,
      ...patch,
      methods: { ...settings.methods, ...patch.methods },
      password: { ...settings.password, ...patch.password },
    });
    setSettings((await save(patch, done)) ?? before);
  }

  /** Why a switch can't move just now, in words. */
  function blocked(method: Method): string | undefined {
    if (method === "password" && methods.username) {
      return "Turn off Username first: it's typed with a password";
    }
    // The last method stays on: with none, nobody could sign in.
    if (methods[method] && on === 1 && MAKES_ACCOUNTS.includes(method)) {
      return "Turn on another method before turning this one off";
    }
  }

  const control = (method: Method, label: string, ready = true) => (
    <Switch
      aria-label={label}
      checked={methods[method]}
      disabled={busy || !ready || blocked(method) !== undefined}
      onCheckedChange={(value) =>
        void change(
          { methods: { [method]: value } },
          `${label} is ${value ? "on" : "off"}`,
        )
      }
      title={blocked(method)}
    />
  );

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
      <div className="grid gap-5">
        <MethodGroup
          description="People prove who they are from their inbox, with nothing to remember."
          icon={LiveMail}
          id="email"
          title="Email"
        >
          <MethodRow
            control={control("email_code", "Email code")}
            description="Six digits to type in. They last 10 minutes."
            title="Sign in with a code"
          />
          <MethodRow
            control={control("email_link", "Email link")}
            description={
              methods.email_code
                ? "A button in the same email, for one press instead of six digits."
                : "A button in the email that signs them in. It works once, for 10 minutes."
            }
            title="Sign in with a link"
          />
          {methods.email_link ? (
            <MethodRow
              control={
                <Switch
                  aria-label="Only in the same browser"
                  checked={settings.email_link_same_browser}
                  disabled={busy}
                  onCheckedChange={(value) =>
                    void change(
                      { email_link_same_browser: value },
                      value
                        ? "Links open only where they were asked for"
                        : "Links open in any browser",
                    )
                  }
                />
              }
              description="A forwarded link then signs nobody in, but people who ask on a laptop can't open it on their phone."
              nested
              title="Only in the same browser"
            />
          ) : null}
          <MethodRow
            control={
              <Switch
                aria-label="Verify new addresses"
                checked={settings.require_email_verification}
                disabled={busy}
                onCheckedChange={(value) =>
                  void change(
                    { require_email_verification: value },
                    value
                      ? "New accounts must verify their email"
                      : "Email verification is optional",
                  )
                }
              />
            }
            description="New accounts prove the address is theirs before they get in. Without it, people can sign up with someone else's."
            title="Verify new addresses"
          />
        </MethodGroup>
        <MethodGroup
          aside={control("password", "Password")}
          description={
            methods.username
              ? "Stays on while usernames are on."
              : "An email address and a password."
          }
          icon={LiveLock}
          id="password"
          title="Password"
        >
          {methods.password ? (
            <>
              <MethodRow
                control={control("username", "Username")}
                description="People pick one when they sign up, and can type it in place of their email."
                title="Usernames"
              />
              <MethodRow
                control={
                  <MinimumLength
                    busy={busy}
                    key={settings.password.min_length}
                    onSave={(min_length) =>
                      void change(
                        { password: { min_length } },
                        `New passwords need ${min_length} characters`,
                      )
                    }
                    stored={settings.password.min_length}
                  />
                }
                description="For new passwords, from 8 to 128. Existing ones keep working."
                title="Minimum length"
              />
              <MethodRow
                control={
                  <Switch
                    aria-label="Refuse leaked passwords"
                    checked={settings.password.check_leaked}
                    disabled={busy}
                    onCheckedChange={(value) =>
                      void change(
                        { password: { check_leaked: value } },
                        value
                          ? "Leaked passwords are refused"
                          : "Leaked passwords are allowed",
                      )
                    }
                  />
                }
                description="Checks new passwords against known breaches. The password itself is never sent anywhere."
                title="Refuse leaked passwords"
              />
            </>
          ) : null}
        </MethodGroup>
        <MethodGroup
          description="One press, with an account they already have."
          icon={LiveUsersRound}
          id="social"
          title="Google and GitHub"
        >
          {AUTH_PROVIDERS.map((provider) => {
            const { source } = app.providers[provider];
            const label = AUTH_PROVIDER_LABEL[provider];
            return (
              <MethodRow
                badge={
                  source === "shared" && methods[provider] ? (
                    <SettingsBadge>Test credentials</SettingsBadge>
                  ) : null
                }
                control={
                  <>
                    <Button
                      onClick={() => setSetUp(provider)}
                      size="xs"
                      variant="raised"
                    >
                      {source === "own" ? "Credentials" : "Set up"}
                    </Button>
                    {control(provider, label, source !== "none")}
                  </>
                }
                description={
                  source === "own"
                    ? `Uses your own ${label} app.`
                    : source === "shared"
                      ? `Works here with nothing to set up. Production needs your own ${label} app, so people see your name.`
                      : `Add your ${label} app's credentials to turn it on.`
                }
                key={provider}
                mark={<AuthProviderMark provider={provider} />}
                title={label}
              />
            );
          })}
        </MethodGroup>
        <MethodGroup
          aside={control("passkey", "Passkey")}
          description="A fingerprint, face or device PIN. People add one from their account page after signing up."
          icon={LiveFingerprint}
          id="passkeys"
          title="Passkeys"
        />
        <MethodGroup
          choice={
            <SegmentedControl
              aria-label="Two-factor"
              onChange={(next) => {
                if (!busy && next !== settings.two_factor) {
                  void change({ two_factor: next }, TWO_FACTOR[next].done);
                }
              }}
              options={(["off", "optional", "required"] as const).map(
                (value) => ({ label: TWO_FACTOR[value].label, value }),
              )}
              value={settings.two_factor}
            />
          }
          description={`A second step: a code from an authenticator app, or a backup code. ${TWO_FACTOR[settings.two_factor].hint}`}
          icon={LiveShieldCheck}
          id="two-factor"
          title="Two-factor"
        />
      </div>
      <AuthSignInPreview
        badge={!app.settings.branding.hide_badge}
        address={app.issuer.replace(/^https?:\/\//, "")}
        color={branding.primary_color ?? DEFAULT_BRAND}
        headline={branding.headline ?? ""}
        homeLink={!!branding.home_url}
        imageUrl={branding.image_url ?? ""}
        layout={branding.layout ?? "centered"}
        logoUrl={branding.logo_url ?? ""}
        methods={methods}
        name={branding.display_name ?? app.name}
        tagline={branding.tagline ?? ""}
      />
      {setUp ? (
        <AuthProviderDialog
          app={app}
          onDone={(next) =>
            setSettings((current) => ({
              ...current,
              methods: { ...current.methods, ...next },
            }))
          }
          onOpenChange={(open) => {
            if (!open) setSetUp(null);
          }}
          provider={setUp}
        />
      ) : null}
    </div>
  );
}

function MinimumLength({
  stored,
  busy,
  onSave,
}: {
  stored: number;
  busy: boolean;
  onSave: (length: number) => void;
}) {
  const [typed, setTyped] = useState(String(stored));
  const length = Number(typed);
  const valid = Number.isInteger(length) && length >= 8 && length <= 128;
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && length !== stored && !busy) onSave(length);
      }}
    >
      {length === stored ? null : (
        <Button
          disabled={!valid || busy}
          size="xs"
          type="submit"
          variant="raised"
        >
          Save
        </Button>
      )}
      <Input
        aria-invalid={!valid}
        aria-label="Minimum length"
        className={`${DASH_FIELD} w-16 text-center`}
        inputMode="numeric"
        max={128}
        min={8}
        onChange={(event) => setTyped(event.target.value)}
        type="number"
        value={typed}
      />
    </form>
  );
}
