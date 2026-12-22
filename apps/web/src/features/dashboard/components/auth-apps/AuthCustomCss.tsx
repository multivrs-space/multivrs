"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveSquareTerminal } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { useAuthSettings } from "./auth-api";

/** CSS of the developer's own, for the pages we host. */
export function AuthCustomCss({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(app.settings.branding.custom_css ?? "");
  const [css, setCss] = useState(stored);
  const problem = css.includes("<") ? "Leave out < and any HTML." : null;

  return (
    <SettingsCard id="custom-css">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (css === stored || problem || busy) return;
          const saved = await save(
            { branding: { custom_css: css.trim() || null } },
            css.trim() ? "Your CSS is live" : "Your CSS is gone",
          );
          if (!saved) return;
          setStored(saved.branding.custom_css ?? "");
          setCss(saved.branding.custom_css ?? "");
        }}
      >
        <SettingsCardBody
          description="Added after ours on the pages we host. <SignIn /> in your own app takes your app's CSS already."
          icon={LiveSquareTerminal}
          title="Your own CSS"
        >
          <Textarea
            aria-label="Your own CSS"
            className={cn(
              DASH_FIELD,
              "h-auto max-h-96 min-h-28 py-2.5 font-geist-mono md:text-[12.5px]",
            )}
            maxLength={20_000}
            onChange={(event) => setCss(event.target.value)}
            placeholder={".card {\n  border-radius: 4px;\n}"}
            spellCheck={false}
            value={css}
          />
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={css === stored || Boolean(problem) || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText={
            problem ? (
              <span className="text-destructive" role="alert">
                {problem}
              </span>
            ) : (
              "Open the test page to see it."
            )
          }
        />
      </form>
    </SettingsCard>
  );
}
