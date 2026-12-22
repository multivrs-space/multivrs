"use client";

import { useState } from "react";
import { LiveBot, LiveFileText } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { AuthField } from "./AuthField";
import { useAuthSettings } from "./auth-api";

const HTTPS = /^https:\/\/\S+\.\S+/;

/** What people agree to, and keeping scripts out. */
export function AuthRules({ app }: { app: AuthAppDetail }) {
  return (
    <>
      <BotProtection app={app} />
      <LegalPages app={app} />
    </>
  );
}

function BotProtection({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [on, setOn] = useState(app.settings.bot_protection === true);
  return (
    <SettingsCard id="bots">
      <SettingsCardBody
        aside={
          <Switch
            aria-label="Bot protection"
            checked={on}
            disabled={busy}
            onCheckedChange={async (bot_protection) => {
              const saved = await save(
                { bot_protection },
                `Bot protection is ${bot_protection ? "on" : "off"}`,
              );
              if (saved) setOn(saved.bot_protection === true);
            }}
          />
        }
        description="Each browser solves a small puzzle by itself before it can sign up or ask for an email. People don't see it; scripts that try thousands slow to a crawl."
        icon={LiveBot}
        title="Bot protection"
      />
    </SettingsCard>
  );
}

function LegalPages({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(app.settings.legal);
  const [terms, setTerms] = useState(stored?.terms_url ?? "");
  const [privacy, setPrivacy] = useState(stored?.privacy_url ?? "");
  const [required, setRequired] = useState(stored?.required === true);
  const wrong = [terms, privacy].some(
    (url) => url.trim() && !HTTPS.test(url.trim()),
  );
  const problem = wrong
    ? "Use addresses that start with https://."
    : required && !terms.trim() && !privacy.trim()
      ? "Add an address for people to agree to."
      : null;
  const changed =
    terms.trim() !== (stored?.terms_url ?? "") ||
    privacy.trim() !== (stored?.privacy_url ?? "") ||
    required !== (stored?.required === true);

  return (
    <SettingsCard id="legal">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!changed || problem || busy) return;
          const saved = await save(
            {
              legal: {
                privacy_url: privacy.trim() || null,
                required,
                terms_url: terms.trim() || null,
              },
            },
            "Terms and privacy saved",
          );
          if (saved) setStored(saved.legal);
        }}
      >
        <SettingsCardBody
          description="Linked under the sign-up form."
          icon={LiveFileText}
          title="Terms and privacy"
        >
          <div className="grid gap-4">
            <AuthField
              id="terms-url"
              label="Terms of service"
              maxLength={2000}
              onChange={setTerms}
              optional
              placeholder="https://example.com/terms"
              value={terms}
            />
            <AuthField
              id="privacy-url"
              label="Privacy policy"
              maxLength={2000}
              onChange={setPrivacy}
              optional
              placeholder="https://example.com/privacy"
              value={privacy}
            />
            <div className="flex items-center justify-between gap-4">
              <label className="text-[13px]" htmlFor="terms-required">
                Ask everyone to agree
                <span className="mt-0.5 block text-[12px] text-muted-foreground">
                  People who already have an account are asked the next time
                  they sign in. We keep when they agreed.
                </span>
              </label>
              <Switch
                checked={required}
                id="terms-required"
                onCheckedChange={setRequired}
              />
            </div>
          </div>
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={!changed || Boolean(problem) || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText={
            problem && changed ? (
              <span className="text-destructive" role="alert">
                {problem}
              </span>
            ) : (
              "Leave both empty to show nothing."
            )
          }
        />
      </form>
    </SettingsCard>
  );
}
