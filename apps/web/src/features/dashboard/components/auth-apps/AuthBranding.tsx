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
import { AuthCodeLook } from "./AuthCodeLook";
import { AuthLivePageCard, livePageDraft } from "./AuthLivePageCard";
import { AddressField, addressOk } from "./AuthLookFields";
import { AuthSignInPreview, type PreviewPlace } from "./AuthSignInPreview";
import { appearanceOf, type PreviewLook } from "./appearance-code";
import { useAuthSettings } from "./auth-api";

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
export const DEFAULT_BRAND = "#7c3aed";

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

  const [page, setPage] = useState(livePageDraft(stored));
  const [place, setPlace] = useState<PreviewPlace>("app");
  // Starts from what they picked for the hosted page, if they did.
  const [look, setLook] = useState<PreviewLook>({
    buttons: "rows",
    headline: stored.headline ?? "",
    image: stored.image_url ?? "",
    layout: stored.layout ?? "none",
    tagline: stored.tagline ?? "",
    theme: "default",
  });

  const colorOk = HEX.test(color.trim());
  const logoOk = addressOk(logo);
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
              description="What <SignIn /> and your emails start with. Your code can change any of it for your app."
              icon={LiveSparkles}
              title="Name, logo and colour"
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
        <AuthCodeLook
          color={colorOk ? color.trim() : DEFAULT_BRAND}
          look={look}
          onChange={(next) => {
            setLook(next);
            setPlace("app");
          }}
        />
        <AuthLivePageCard
          address={`${app.issuer}/sign-in`}
          busy={busy}
          color={colorOk ? color.trim() : DEFAULT_BRAND}
          draft={page}
          onChange={(next) => {
            setPage(next);
            setPlace("live");
          }}
          onSave={async (branding) => {
            const saved = await save(
              { branding },
              "Your hosted page is updated",
            );
            if (saved) setStored(saved.branding);
          }}
          stored={stored}
        />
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
        appearance={appearanceOf({
          ...look,
          image: addressOk(look.image) ? look.image : "",
        })}
        badge={!stored.hide_badge}
        color={colorOk ? color.trim() : DEFAULT_BRAND}
        development={app.environment === "development"}
        live={{
          look: {
            headline: page.headline.trim(),
            homeLink: addressOk(page.home) && !!page.home.trim(),
            imageUrl: addressOk(page.image) ? page.image.trim() : "",
            layout: page.layout,
            tagline: page.tagline.trim(),
          },
          onPlace: setPlace,
          place,
        }}
        logoUrl={logoOk ? logo.trim() : ""}
        methods={app.settings.methods}
        name={name.trim() || app.name}
        providers={app.providers}
      />
    </div>
  );
}
