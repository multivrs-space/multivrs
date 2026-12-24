"use client";

import { CopyButton } from "@/components/CopyButton";
import { LiveArrowUpRight, LiveGlobe } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthAppSettings,
  AuthLayout,
} from "@/features/dashboard/types/auth-app.types";
import { AuthField } from "./AuthField";
import { AuthLayoutPicker } from "./AuthLayoutPicker";
import { AddressField, addressOk } from "./AuthLookFields";

type Branding = AuthAppSettings["branding"];

export interface LivePageDraft {
  layout: AuthLayout;
  image: string;
  headline: string;
  tagline: string;
  home: string;
}

export function livePageDraft(stored: Branding): LivePageDraft {
  return {
    headline: stored.headline ?? "",
    home: stored.home_url ?? "",
    image: stored.image_url ?? "",
    layout: stored.layout ?? "centered",
    tagline: stored.tagline ?? "",
  };
}

/** The page we host, for apps that don't build their own. */
export function AuthLivePageCard({
  address,
  busy,
  color,
  draft,
  stored,
  onChange,
  onSave,
}: {
  address: string;
  busy: boolean;
  color: string;
  draft: LivePageDraft;
  stored: Branding;
  onChange: (draft: LivePageDraft) => void;
  onSave: (branding: Partial<Branding>) => Promise<void>;
}) {
  const before = livePageDraft(stored);
  const changed = (Object.keys(before) as (keyof LivePageDraft)[]).some(
    (key) => draft[key].trim() !== before[key],
  );
  const ok = addressOk(draft.image) && addressOk(draft.home);
  const set = (part: Partial<LivePageDraft>) => onChange({ ...draft, ...part });

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || !ok || busy) return;
    void onSave({
      headline: draft.headline.trim() || null,
      home_url: draft.home.trim() || null,
      image_url: draft.image.trim() || null,
      layout: draft.layout,
      tagline: draft.tagline.trim() || null,
    });
  }

  return (
    <SettingsCard id="live-page">
      <form onSubmit={submit}>
        <SettingsCardBody
          description="Only for apps with no sign-in page of their own. This doesn't change <SignIn /> in your app. To use it, set MULTIVRS_AUTH_SIGN_IN_URL=hosted."
          icon={LiveGlobe}
          title="Hosted page"
        >
          <div className="grid gap-5">
            <div className="flex min-w-0 items-center gap-1 rounded-tile border border-hairline py-1.5 pr-1.5 pl-3.5">
              <code className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
                {address.replace(/^https?:\/\//, "")}
              </code>
              <CopyButton className="shrink-0" text={address} />
              <a
                className={buttonVariants({ size: "sm", variant: "raised" })}
                data-icon-trigger
                href={address}
                rel="noopener"
                target="_blank"
              >
                Open
                <LiveArrowUpRight className="size-3.5" />
              </a>
            </div>
            <AuthLayoutPicker
              color={color}
              onChange={(layout) => set({ layout })}
              value={draft.layout}
            />
            {draft.layout === "split" ? (
              <>
                <AuthField
                  id="page-headline"
                  label="Headline"
                  maxLength={80}
                  onChange={(headline) => set({ headline })}
                  placeholder="Say what your app is for"
                  value={draft.headline}
                />
                <AuthField
                  id="page-tagline"
                  label="Line under it"
                  maxLength={200}
                  onChange={(tagline) => set({ tagline })}
                  optional
                  value={draft.tagline}
                />
              </>
            ) : null}
            {draft.layout === "centered" ? null : (
              <AddressField
                hint="Leave it empty for artwork drawn from your colour."
                id="page-image"
                label="Picture address"
                ok={addressOk(draft.image)}
                onChange={(image) => set({ image })}
                placeholder="https://example.com/sign-in.jpg"
                value={draft.image}
              />
            )}
            <AddressField
              hint="Adds a “Back to website” link. Leave it empty for none."
              id="page-home"
              label="Your website"
              ok={addressOk(draft.home)}
              onChange={(home) => set({ home })}
              placeholder="https://example.com"
              value={draft.home}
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
          helperText="To use your own address, such as accounts.example.com, add your domain under Keys and URLs."
        />
      </form>
    </SettingsCard>
  );
}
