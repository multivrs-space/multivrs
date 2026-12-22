"use client";

import { type CSSProperties, useState } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveMonitor, LiveMoon, LiveSun } from "@/components/icons/animated";
import type {
  AuthAppSettings,
  AuthLayout,
  AuthProviderSetup,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { providerIsOn } from "./AuthProviderDialog";
import { AuthProviderMark } from "./AuthProviderMark";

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

// Drawn like `.folds` in the hosted page's stylesheet.
const LIT = "color-mix(in oklab, var(--p-brand) 72%, white)";
const DEEP = "color-mix(in oklab, var(--p-brand) 55%, #050507)";
const FOLDS = [
  "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.09) 0 1px, rgb(255 255 255 / 0.05) 1px, transparent 14px, rgb(0 0 0 / 0.16) 26px)",
  `radial-gradient(38% 58% at 78% 12%, ${LIT}, transparent 72%)`,
  "radial-gradient(62% 48% at 20% 42%, var(--p-brand), transparent 74%)",
  `radial-gradient(70% 46% at 92% 74%, ${DEEP}, transparent 76%)`,
  `linear-gradient(200deg, ${DEEP}, #08080a 88%)`,
].join(", ");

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
  providers: offered,
  address,
  badge,
  layout,
  imageUrl,
  headline,
  tagline,
  homeLink,
}: {
  layout: AuthLayout;
  imageUrl: string;
  headline: string;
  tagline: string;
  /** Whether there's a website to go back to. */
  homeLink: boolean;
  badge: boolean;
  name: string;
  color: string;
  logoUrl: string;
  methods: AuthAppSettings["methods"];
  providers: AuthProviderSetup[];
  address: string;
}) {
  const [theme, setTheme] = useState<keyof typeof THEMES>("light");
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const split = layout === "split";
  const cover = layout === "cover";
  const providers = offered.filter(({ id }) => providerIsOn(methods, id));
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
    ...(layout === "centered" && {
      backgroundImage:
        "radial-gradient(60% 45% at 50% 0%, color-mix(in oklab, var(--p-brand) 16%, transparent), transparent)",
    }),
  };
  const mark = (size: string) =>
    logoUrl && logoUrl !== brokenLogo ? (
      // biome-ignore lint/performance/noImgElement: any address the person types.
      <img
        alt=""
        className={cn("shrink-0 object-cover", size)}
        onError={() => setBrokenLogo(logoUrl)}
        src={logoUrl}
      />
    ) : (
      <span
        className={cn(
          "grid shrink-0 place-items-center bg-(--p-brand) font-semibold text-(--p-ink)",
          size,
        )}
      >
        {[...name][0]?.toUpperCase()}
      </span>
    );
  const back = homeLink ? (
    <span
      className={cn(
        "flex h-6 shrink-0 items-center rounded-full px-2.5 text-[10px] font-medium",
        split
          ? "bg-black/30 text-white ring-1 ring-white/20"
          : "absolute top-3 left-3 z-10 bg-(--p-surface) text-(--p-text-2) ring-1 ring-(--p-line)",
      )}
    >
      ← Back to website
    </span>
  ) : null;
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
        description={`For testing, or if you'd rather not build your own. ${address}`}
        icon={LiveMonitor}
        title="The page we host"
      />
      <div
        aria-label={`Preview of the ${name} sign-in page`}
        className={cn(
          "relative isolate m-5 mt-4 overflow-hidden rounded-tile border border-hairline bg-(--p-bg) text-(--p-text)",
          split ? "grid grid-cols-2" : "px-5 py-9",
        )}
        role="img"
        style={style}
      >
        {split ? (
          <div className="relative isolate m-1.5 flex min-w-0 flex-col justify-between gap-6 overflow-hidden rounded-[12px] p-4 text-white">
            <Artwork imageUrl={imageUrl} shaded />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2 text-[12px] font-semibold">
                {mark("size-6 rounded-[7px] text-[11px]")}
                <span className="truncate">{name}</span>
              </span>
              {back}
            </div>
            <div className="wrap-anywhere">
              <p className="text-[20px] leading-[1.08] font-medium tracking-[-0.03em] text-balance">
                {headline}
              </p>
              <p className="mt-2 text-[11.5px] text-white/80">{tagline}</p>
            </div>
          </div>
        ) : (
          back
        )}
        {cover ? <Artwork imageUrl={imageUrl} /> : null}
        <div
          className={cn(
            "mx-auto grid w-full max-w-72",
            split ? "content-center px-5 py-9" : "justify-items-center",
          )}
        >
          <div
            className={cn(
              "grid w-full",
              !split && "justify-items-center",
              cover &&
                "rounded-[16px] bg-(--p-surface) p-5 shadow-[0_24px_60px_-20px_rgb(0_0_0/0.5)]",
            )}
          >
            {split ? null : mark("size-10 rounded-[11px] text-[17px]")}
            <p
              className={cn(
                "max-w-full truncate text-[18px] font-semibold tracking-[-0.02em]",
                !split && "mt-4",
              )}
            >
              Sign in to {name}
            </p>
            <p className="mt-1 text-[11.5px] text-(--p-text-2)">
              Welcome back. Choose how you'd like to continue.
            </p>
            <div
              className={cn(
                "mt-5 grid w-full gap-3 text-[11.5px]",
                layout === "centered" &&
                  "rounded-[14px] border border-(--p-line) bg-(--p-surface) p-4 shadow-[0_24px_48px_-24px_rgb(9_9_11/0.2)]",
              )}
            >
              {providers.length ? (
                <div
                  className={cn(
                    "grid gap-2",
                    providers.length > 1 && "grid-cols-2",
                  )}
                >
                  {providers.map((provider) => (
                    <span
                      className={`${field} flex min-w-0 items-center justify-center gap-1.5 font-medium`}
                      key={provider.id}
                    >
                      <AuthProviderMark provider={provider} />
                      <span className="truncate">{provider.label}</span>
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
          </div>
          {badge ? (
            <p
              className={cn(
                "mt-4 text-[10.5px]",
                cover
                  ? "rounded-full bg-black/40 px-2.5 py-1 text-white/80"
                  : "text-(--p-text-2)",
              )}
            >
              Secured by <span className="font-semibold">Multivrs</span>
            </p>
          ) : null}
        </div>
      </div>
    </DashCard>
  );
}

/** The hosted page's artwork: the app's picture, or folds of its colour. */
function Artwork({ imageUrl, shaded }: { imageUrl: string; shaded?: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  const shade =
    "linear-gradient(rgb(0 0 0 / 0.32), transparent 22%, transparent 48%, rgb(0 0 0 / 0.66))";
  return (
    <div className="absolute inset-0 -z-10" style={{ background: FOLDS }}>
      {imageUrl && imageUrl !== broken ? (
        // biome-ignore lint/performance/noImgElement: any address the person types.
        <img
          alt=""
          className="absolute inset-0 size-full object-cover"
          onError={() => setBroken(imageUrl)}
          referrerPolicy="no-referrer"
          src={imageUrl}
        />
      ) : null}
      {shaded ? (
        <div className="absolute inset-0" style={{ background: shade }} />
      ) : null}
    </div>
  );
}
