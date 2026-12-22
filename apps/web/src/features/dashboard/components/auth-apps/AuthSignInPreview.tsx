"use client";

import { type CSSProperties, type ReactNode, useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveMonitor, LiveMoon, LiveSun } from "@/components/icons/animated";
import type {
  AuthAppSettings,
  AuthProviderSetup,
} from "@/features/dashboard/types/auth-app.types";
import { AuthLivePreview, type LivePageLook } from "./AuthLivePreview";
import { providerIsOn } from "./AuthProviderDialog";
import { AuthProviderMark } from "./AuthProviderMark";
import { inkFor } from "./auth-ink";

type Variables = Record<`--${string}`, string>;

// The form's own colours, which don't follow the dashboard's theme.
const THEMES: Record<"dark" | "light", Variables> = {
  dark: {
    "--p-bg": "#18181b",
    "--p-dev": "#f5b74e",
    "--p-line": "#3a3a41",
    "--p-page": "#0c0c0e",
    "--p-text": "#fafafa",
    "--p-text-2": "#a1a1aa",
  },
  light: {
    "--p-bg": "#ffffff",
    "--p-dev": "#9a5b00",
    "--p-line": "#d9d9de",
    "--p-page": "#f4f4f5",
    "--p-text": "#18181b",
    "--p-text-2": "#63636e",
  },
};

const LINK =
  "font-medium underline decoration-current/35 underline-offset-[3px]";

export type PreviewPlace = "app" | "live";

/**
 * A still picture of signing in with the settings being edited: `<SignIn />`
 * in the app and, given its look, the live page.
 */
export function AuthSignInPreview({
  name,
  color,
  logoUrl,
  methods,
  providers: offered,
  badge,
  development,
  live,
}: {
  live?: {
    look: LivePageLook;
    place: PreviewPlace;
    onPlace: (place: PreviewPlace) => void;
  };
  badge: boolean;
  development: boolean;
  name: string;
  color: string;
  logoUrl: string;
  methods: AuthAppSettings["methods"];
  providers: AuthProviderSetup[];
}) {
  const [theme, setTheme] = useState<keyof typeof THEMES>("light");
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const providers = offered.filter(({ id }) => providerIsOn(methods, id));
  const emails = methods.email_code || methods.email_link;
  const typed = methods.password || emails;
  const box =
    "flex h-10 min-w-0 items-center justify-center gap-2 rounded-[8px] px-3 font-medium";
  const style: CSSProperties & Variables = {
    ...THEMES[theme],
    "--p-brand": color,
    "--p-ink": inkFor(color),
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
            ? "The live page, in the design you picked."
            : "<SignIn />, which you put on a page of your own app."
        }
        icon={LiveMonitor}
        title="How it looks"
      />
      <div className="grid gap-4 p-5 pt-4">
        {live ? (
          <SegmentedControl
            aria-label="What to preview"
            className="justify-self-start"
            onChange={live.onPlace}
            options={[
              { label: "In your app", value: "app" },
              { label: "Live page", value: "live" },
            ]}
            value={live.place}
          />
        ) : null}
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
          <div
            aria-label={`Preview of the ${name} sign-in form`}
            className="rounded-tile border border-hairline bg-(--p-page) px-5 py-9 text-(--p-text)"
            role="img"
            style={style}
          >
            <div className="mx-auto grid w-full max-w-90 gap-4.5 rounded-[12px] border border-(--p-line) bg-(--p-bg) p-7 text-[13px]">
              <div className="min-w-0">
                {logoUrl && logoUrl !== brokenLogo ? (
                  // biome-ignore lint/performance/noImgElement: any address the person types.
                  <img
                    alt=""
                    className="mb-4 h-8 max-w-36 object-contain object-left"
                    onError={() => setBrokenLogo(logoUrl)}
                    src={logoUrl}
                  />
                ) : null}
                <p className="wrap-anywhere text-[19px] leading-tight font-semibold tracking-[-0.01em] text-balance">
                  Sign in to {name}
                </p>
              </div>
              {providers.length ? (
                <div className="grid gap-2">
                  {providers.map((provider) => (
                    <span
                      className={`${box} border border-(--p-line)`}
                      key={provider.id}
                    >
                      <AuthProviderMark provider={provider} />
                      <span className="truncate">
                        Continue with {provider.label}
                      </span>
                    </span>
                  ))}
                </div>
              ) : null}
              {providers.length && typed ? (
                <div className="flex items-center gap-3 text-[12px] text-(--p-text-2) before:h-px before:flex-1 before:bg-(--p-line) after:h-px after:flex-1 after:bg-(--p-line)">
                  or
                </div>
              ) : null}
              {typed ? (
                <div className="grid gap-3.5">
                  <Field
                    label={
                      methods.username && methods.password
                        ? "Email or username"
                        : "Email"
                    }
                  />
                  {methods.password ? (
                    <Field
                      aside={<span className={LINK}>Forgot password?</span>}
                      label="Password"
                    />
                  ) : null}
                  <span className={`${box} bg-(--p-brand) text-(--p-ink)`}>
                    {methods.password ? "Sign in" : "Email me a code"}
                  </span>
                </div>
              ) : null}
              {methods.password && emails ? (
                <span className={`${LINK} justify-self-center`}>
                  Email me a code instead
                </span>
              ) : null}
              {methods.guest ? (
                <span className={`${LINK} justify-self-center`}>
                  Continue as a guest
                </span>
              ) : null}
              <p className="text-center text-(--p-text-2)">
                New to {name}?{" "}
                <span className={`${LINK} text-(--p-text)`}>
                  Create an account
                </span>
              </p>
              {badge || development ? (
                <p className="flex justify-center gap-2 border-t border-(--p-line) pt-4 text-[12px] text-(--p-text-2)">
                  {development ? (
                    <span className="font-medium text-(--p-dev)">
                      Development
                    </span>
                  ) : null}
                  {badge ? <span>Secured by Multivrs</span> : null}
                </p>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </DashCard>
  );
}

function Field({ label, aside }: { label: string; aside?: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <span className="flex items-baseline justify-between gap-3 font-medium">
        {label}
        {aside}
      </span>
      <span className="h-10 rounded-[8px] border border-(--p-line)" />
    </div>
  );
}
