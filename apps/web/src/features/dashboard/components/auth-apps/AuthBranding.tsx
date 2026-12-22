"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveShieldCheck, LiveSparkles } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { AuthSignInPreview } from "./AuthSignInPreview";
import { useAuthSettings } from "./auth-api";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const DEFAULT_BRAND = "#7c3aed";
const HTTPS = /^https:\/\/\S+\.\S+/;

/** The colour input only takes six digits. */
function sixDigits(color: string): string {
  return color.length === 4
    ? `#${[...color.slice(1)].map((digit) => digit + digit).join("")}`
    : color;
}

/** Name, logo and colour, beside a preview that follows every keystroke. */
export function AuthBranding({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(app.settings.branding);
  const [name, setName] = useState(stored.display_name ?? "");
  const [logo, setLogo] = useState(stored.logo_url ?? "");
  const [color, setColor] = useState(stored.primary_color ?? DEFAULT_BRAND);

  const colorOk = HEX.test(color.trim());
  const logoOk = !logo.trim() || HTTPS.test(logo.trim());
  const ok = colorOk && logoOk;
  const changed =
    name.trim() !== (stored.display_name ?? "") ||
    logo.trim() !== (stored.logo_url ?? "") ||
    color.trim().toLowerCase() !==
      (stored.primary_color ?? DEFAULT_BRAND).toLowerCase();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    const saved = await save(
      {
        branding: {
          display_name: name.trim() || null,
          logo_url: logo.trim() || null,
          primary_color: color.trim().toLowerCase(),
        },
      },
      "Branding is live",
    );
    if (saved) setStored(saved.branding);
  }

  async function setBadge(hidden: boolean) {
    const saved = await save(
      { branding: { hide_badge: hidden } },
      hidden
        ? "Your sign-in form no longer shows our name"
        : "Your sign-in form shows “Secured by Multivrs” again",
    );
    if (saved) setStored(saved.branding);
  }

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="grid gap-5">
        <SettingsCard id="branding">
          <form onSubmit={submit}>
            <SettingsCardBody
              description="<SignIn /> in your app starts with these, and so do your emails. The page around the form is yours to design, and CSS variables such as --mv-radius change the rest."
              icon={LiveSparkles}
              title="Look"
            >
              <div className="grid gap-5">
                <div className="grid gap-2">
                  <Label className="text-xs" htmlFor="brand-name">
                    Name people see
                  </Label>
                  <Input
                    autoComplete="off"
                    className={DASH_FIELD}
                    id="brand-name"
                    maxLength={100}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={app.name}
                    value={name}
                  />
                </div>
                <div className="grid gap-2">
                  <Label className="text-xs" htmlFor="brand-color">
                    Colour
                  </Label>
                  <div className="flex items-center gap-2">
                    <input
                      aria-label="Pick a colour"
                      className="size-9 shrink-0 cursor-pointer rounded-control border border-hairline bg-transparent p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-moz-color-swatch]:rounded-[6px] [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[6px] [&::-webkit-color-swatch]:border-0"
                      onChange={(event) => setColor(event.target.value)}
                      type="color"
                      value={sixDigits(colorOk ? color.trim() : DEFAULT_BRAND)}
                    />
                    <Input
                      aria-invalid={!colorOk}
                      autoComplete="off"
                      className={`${DASH_FIELD} w-32 font-geist-mono`}
                      id="brand-color"
                      maxLength={7}
                      onChange={(event) => setColor(event.target.value)}
                      spellCheck={false}
                      value={color}
                    />
                  </div>
                  {colorOk ? null : (
                    <p className="text-[12px] text-destructive">
                      Use a hex colour such as #0f766e.
                    </p>
                  )}
                </div>
                <AddressField
                  hint="A square image works best. Without one, the first letter of the name is used."
                  id="brand-logo"
                  label="Logo address"
                  ok={logoOk}
                  onChange={setLogo}
                  placeholder="https://example.com/logo.png"
                  value={logo}
                />
              </div>
            </SettingsCardBody>
            <SettingsCardFooter
              action={
                <Button
                  disabled={!changed || !ok || busy}
                  size="sm"
                  type="submit"
                  variant="hero"
                >
                  {busy ? "Saving…" : "Save"}
                </Button>
              }
              helperText="Live as soon as you save."
            />
          </form>
        </SettingsCard>
        <SettingsCard id="badge">
          <SettingsCardBody
            aside={
              <Switch
                aria-label="Show “Secured by Multivrs”"
                checked={!stored.hide_badge}
                disabled={busy || (!app.canHideBadge && !stored.hide_badge)}
                onCheckedChange={(shown) => void setBadge(!shown)}
              />
            }
            description={
              app.canHideBadge
                ? "A small line under the sign-in form. Turn it off to show only your own name."
                : "A small line under the sign-in form. Pro plans can turn it off."
            }
            icon={LiveShieldCheck}
            title="“Secured by Multivrs”"
          />
        </SettingsCard>
      </div>
      <AuthSignInPreview
        badge={!stored.hide_badge}
        color={colorOk ? color.trim() : DEFAULT_BRAND}
        development={app.environment === "development"}
        logoUrl={logoOk ? logo.trim() : ""}
        methods={app.settings.methods}
        name={name.trim() || app.name}
        providers={app.providers}
      />
    </div>
  );
}

function AddressField({
  id,
  label,
  hint,
  ok,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  hint: string;
  ok: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="grid gap-2">
      <Label className="text-xs" htmlFor={id}>
        {label}
      </Label>
      <Input
        aria-describedby={`${id}-hint`}
        aria-invalid={!ok}
        autoComplete="off"
        className={DASH_FIELD}
        id={id}
        inputMode="url"
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
      <p
        className={
          ok
            ? "text-[12px] text-muted-foreground"
            : "text-[12px] text-destructive"
        }
        id={`${id}-hint`}
      >
        {ok ? hint : "Use an address that starts with https://."}
      </p>
    </div>
  );
}
