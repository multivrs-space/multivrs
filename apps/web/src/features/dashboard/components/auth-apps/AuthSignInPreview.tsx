"use client";

import { type CSSProperties, useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveMonitor, LiveMoon, LiveSun } from "@/components/icons/animated";
import type { AuthAppSettings } from "@/features/dashboard/types/auth-app.types";
import { AUTH_PROVIDERS } from "@/features/dashboard/types/auth-app.types";
import { AUTH_PROVIDER_LABEL, AuthProviderMark } from "./AuthProviderMark";

/** White or near-black, whichever reads better: the hosted page's own rule. */
function inkFor(color: string): string {
  const digits =
    color.length === 4
      ? [...color.slice(1)].map((digit) => digit + digit)
      : [color.slice(1, 3), color.slice(3, 5), color.slice(5, 7)];
  const [r = 0, g = 0, b = 0] = digits.map((pair) => {
    const channel = Number.parseInt(pair, 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.06
    ? "#ffffff"
    : "#0a0a0c";
}

type Variables = Record<`--${string}`, string>;

// The hosted page's own colours, which don't follow the dashboard's theme.
const THEMES: Record<"dark" | "light", Variables> = {
  dark: {
    "--p-bg": "#08080a",
    "--p-line": "rgb(255 255 255 / 0.12)",
    "--p-surface": "#111114",
    "--p-text": "#f4f4f6",
    "--p-text-2": "#a3a3ad",
  },
  light: {
    "--p-bg": "#f6f6f7",
    "--p-line": "rgb(9 9 11 / 0.14)",
    "--p-surface": "#ffffff",
    "--p-text": "#0a0a0c",
    "--p-text-2": "#55555e",
  },
};

/** A still picture of the sign-in page with the branding being edited. */
export function AuthSignInPreview({
  name,
  color,
  logoUrl,
  methods,
  address,
  badge,
}: {
  badge: boolean;
  name: string;
  color: string;
  logoUrl: string;
  methods: AuthAppSettings["methods"];
  address: string;
}) {
  const [theme, setTheme] = useState<keyof typeof THEMES>("light");
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const providers = AUTH_PROVIDERS.filter((provider) => methods[provider]);
  const emails = methods.email_code || methods.email_link;
  const typed = methods.password || emails;
  const byEmail = methods.email_link
    ? "Email me a sign-in link"
    : "Email me a sign-in code";
  const field = "h-9 rounded-[9px] border border-(--p-line) bg-(--p-surface)";
  const style: CSSProperties & Variables = {
    ...THEMES[theme],
    "--p-brand": color,
    "--p-ink": inkFor(color),
    backgroundImage:
      "radial-gradient(60% 45% at 50% 0%, color-mix(in oklab, var(--p-brand) 16%, transparent), transparent)",
  };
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
        description={address}
        icon={LiveMonitor}
        title="Preview"
      />
      <div
        aria-label={`Preview of the ${name} sign-in page`}
        className="m-5 mt-4 overflow-hidden rounded-tile border border-hairline bg-(--p-bg) px-5 py-9 text-(--p-text)"
        role="img"
        style={style}
      >
        <div className="mx-auto grid w-full max-w-72 justify-items-center">
          {logoUrl && logoUrl !== brokenLogo ? (
            // biome-ignore lint/performance/noImgElement: any address the person types.
            <img
              alt=""
              className="size-10 rounded-[11px] object-cover"
              onError={() => setBrokenLogo(logoUrl)}
              src={logoUrl}
            />
          ) : (
            <span className="grid size-10 place-items-center rounded-[11px] bg-(--p-brand) text-[17px] font-semibold text-(--p-ink)">
              {[...name][0]?.toUpperCase()}
            </span>
          )}
          <p className="mt-4 max-w-full truncate text-[18px] font-semibold tracking-[-0.02em]">
            Sign in to {name}
          </p>
          <p className="mt-1 text-[11.5px] text-(--p-text-2)">
            Welcome back. Choose how you'd like to continue.
          </p>
          <div className="mt-5 grid w-full gap-3 rounded-[14px] border border-(--p-line) bg-(--p-surface) p-4 text-[11.5px] shadow-[0_24px_48px_-24px_rgb(9_9_11/0.2)]">
            {providers.length ? (
              <div className="flex gap-2">
                {providers.map((provider) => (
                  <span
                    className={`${field} flex flex-1 items-center justify-center gap-1.5 font-medium`}
                    key={provider}
                  >
                    <AuthProviderMark provider={provider} />
                    {AUTH_PROVIDER_LABEL[provider]}
                  </span>
                ))}
              </div>
            ) : null}
            {typed ? (
              <>
                <div className="grid gap-1.5">
                  <span className="font-medium">
                    {methods.username ? "Email or username" : "Email address"}
                  </span>
                  <span
                    className={`${field} flex items-center px-3 text-(--p-text-2)`}
                  >
                    {methods.username ? null : "you@example.com"}
                  </span>
                </div>
                {methods.password ? (
                  <div className="grid gap-1.5">
                    <span className="font-medium">Password</span>
                    <span className={field} />
                  </div>
                ) : null}
                <span className="grid h-9 place-items-center rounded-[9px] bg-(--p-brand) font-medium text-(--p-ink)">
                  {methods.password ? "Continue" : byEmail}
                </span>
                {methods.password && emails ? (
                  <span className="text-center font-medium text-(--p-text-2)">
                    {byEmail} instead
                  </span>
                ) : null}
              </>
            ) : null}
            {methods.passkey ? (
              <span className="text-center font-medium text-(--p-text-2)">
                Use a passkey
              </span>
            ) : null}
          </div>
          {badge ? (
            <p className="mt-4 text-[10.5px] text-(--p-text-2)">
              Secured by <span className="font-semibold">Multivrs</span>
            </p>
          ) : null}
        </div>
      </div>
    </DashCard>
  );
}
