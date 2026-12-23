"use client";

import type { Appearance } from "@multivrs/react";
import { useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import {
  LiveMonitor,
  LiveMoon,
  LiveSmartphone,
  LiveSun,
} from "@/components/icons/animated";
import type {
  AuthAppSettings,
  AuthProviderSetup,
} from "@/features/dashboard/types/auth-app.types";
import { AuthLivePreview, type LivePageLook } from "./AuthLivePreview";
import { providerIsOn } from "./AuthProviderDialog";
import {
  AuthSignInFrame,
  type FormOptions,
  type PreviewScreen,
} from "./AuthSignInFrame";
import { inkFor } from "./auth-ink";

export type PreviewPlace = "app" | "live";

const PLAIN: Appearance = {};

/**
 * Signing in with the settings being edited: the real `<SignIn />`, as the app
 * shows it, and a picture of the page we host.
 */
export function AuthSignInPreview({
  name,
  color,
  logoUrl,
  methods,
  providers: offered,
  appearance = PLAIN,
  badge,
  development,
  live,
}: {
  live?: {
    look: LivePageLook;
    place: PreviewPlace;
    onPlace: (place: PreviewPlace) => void;
  };
  /** The look being tried, as the app's code would give it. */
  appearance?: Appearance;
  badge: boolean;
  development: boolean;
  name: string;
  color: string;
  logoUrl: string;
  methods: AuthAppSettings["methods"];
  providers: AuthProviderSetup[];
}) {
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [screen, setScreen] = useState<PreviewScreen>("desktop");
  const providers = offered.filter(({ id }) => providerIsOn(methods, id));
  const options: FormOptions = {
    badge,
    botProtection: false,
    color,
    development,
    emailCode: methods.email_code || methods.email_link,
    guest: methods.guest ?? false,
    ink: inkFor(color),
    invitedEmail: null,
    logoUrl: logoUrl || null,
    minPasswordLength: 8,
    name,
    next: null,
    notice: null,
    oneTapClientId: null,
    passkey: methods.passkey,
    password: methods.password,
    phrases: {},
    privacyUrl: null,
    providerButtons: providers.map(({ icon, iconUrl, id, label }) => ({
      icon,
      iconUrl,
      id,
      label,
    })),
    providers: providers.map(({ id }) => id),
    termsRequired: false,
    termsUrl: null,
    username: methods.username,
    waitlist: false,
  };
  const onLive = live?.place === "live";
  return (
    <DashCard className="xl:sticky xl:top-20">
      <DashCardHeader
        action={
          <SegmentedControl
            aria-label="Preview theme"
            onChange={setTheme}
            options={[
              { icon: LiveSun, iconOnly: true, label: "Light", value: "light" },
              { icon: LiveMoon, iconOnly: true, label: "Dark", value: "dark" },
            ]}
            value={theme}
          />
        }
        description={
          onLive
            ? "The page we host, for apps with no sign-in page of their own."
            : "<SignIn />, on a page of your own app."
        }
        icon={LiveMonitor}
        title="How it looks"
      />
      <div className="grid gap-4 p-5 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {live ? (
            <SegmentedControl
              aria-label="What to preview"
              onChange={live.onPlace}
              options={[
                { label: "In your app", value: "app" },
                { label: "Hosted page", value: "live" },
              ]}
              value={live.place}
            />
          ) : null}
          {onLive ? null : (
            <SegmentedControl
              aria-label="Screen"
              onChange={setScreen}
              options={[
                {
                  icon: LiveMonitor,
                  iconOnly: true,
                  label: "Computer",
                  value: "desktop",
                },
                {
                  icon: LiveSmartphone,
                  iconOnly: true,
                  label: "Phone",
                  value: "phone",
                },
              ]}
              value={screen}
            />
          )}
        </div>
        {live && onLive ? (
          <AuthLivePreview
            badge={badge}
            color={color}
            logoUrl={logoUrl}
            look={live.look}
            methods={methods}
            name={name}
            providers={providers}
            theme={theme}
          />
        ) : (
          <AuthSignInFrame
            appearance={appearance}
            dark={theme === "dark"}
            options={options}
            screen={screen}
            title={`Preview of the ${name} sign-in form`}
          />
        )}
      </div>
    </DashCard>
  );
}
