"use client";

import { useState } from "react";
import { LivePanelLeft } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { AuthField } from "./AuthField";
import { useAuthSettings } from "./auth-api";

/** Whether links in emails have a page of the app's to open. */
export function hasPages(app: AuthAppDetail): boolean {
  return Boolean(app.settings.pages?.sign_in_url);
}

/** The app's own pages with our forms on them, where links in emails lead. */
export function AuthPages({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(app.settings.pages);
  const [signIn, setSignIn] = useState(stored?.sign_in_url ?? "");
  const [signUp, setSignUp] = useState(stored?.sign_up_url ?? "");
  const local = app.environment === "development";
  const site = local ? "http://localhost:3000" : "https://example.com";
  const changed =
    signIn.trim() !== (stored?.sign_in_url ?? "") ||
    signUp.trim() !== (stored?.sign_up_url ?? "");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || busy) return;
    const pages = {
      sign_in_url: signIn.trim() || null,
      sign_up_url: signUp.trim() || null,
    };
    const saved = await save({ pages }, "Your pages were saved");
    if (saved) setStored(saved.pages);
  }

  return (
    <SettingsCard id="pages">
      <form onSubmit={submit}>
        <SettingsCardBody
          description="The pages of your app with our sign-in and sign-up forms on them. Invitations and sign-in links in emails open there."
          icon={LivePanelLeft}
          title="Your pages"
        >
          <div className="grid gap-4">
            <AuthField
              id="sign-in-page"
              label="Sign-in page"
              maxLength={2000}
              mono
              onChange={setSignIn}
              placeholder={`${site}/sign-in`}
              type="url"
              value={signIn}
            />
            <AuthField
              hint="Leave it empty if your sign-in page does both."
              id="sign-up-page"
              label="Sign-up page"
              maxLength={2000}
              mono
              onChange={setSignUp}
              optional
              placeholder={`${site}/sign-up`}
              type="url"
              value={signUp}
            />
          </div>
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={!changed || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText={
            stored?.sign_in_url
              ? "Full addresses, starting with https://. Localhost works too."
              : "Until your sign-in page is here, emails have a code and no link, and you can't send invitations."
          }
        />
      </form>
    </SettingsCard>
  );
}
