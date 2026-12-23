"use client";

import { useState } from "react";
import { LiveShieldCheck } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  SettingsCard,
  SettingsCardBody,
} from "@/features/dashboard/components/settings/SettingsCard";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  AuthHook,
  AuthHookKind,
  AuthHookTest,
} from "@/features/dashboard/types/auth-app.types";
import { AuthEndpointDialog } from "./AuthEndpointDialog";
import { useAuthResource } from "./auth-api";

const KINDS: Record<
  AuthHookKind,
  { title: string; about: string; secret: string }
> = {
  sign_up: {
    about: "Say no, or give the new account a name and metadata.",
    secret: "SIGN_UP_HOOK_SECRET",
    title: "Before someone signs up",
  },
  sign_in: {
    about: "Say no, with a message for them.",
    secret: "SIGN_IN_HOOK_SECRET",
    title: "Before someone signs in",
  },
};

/** Servers of the customer's own that decide who gets in. */
export function AuthHooks({ appId }: { appId: string }) {
  const { data, error, reload } = useAuthResource<{ data: AuthHook[] }>(
    `/${appId}/hooks`,
    "Your server's checks didn't load",
  );
  const [open, setOpen] = useState<AuthHookKind | null>(null);
  const saved = (kind: AuthHookKind) =>
    data?.data.find((hook) => hook.kind === kind) ?? null;

  return (
    <SettingsCard id="hooks">
      <SettingsCardBody
        description="We ask your server, wait up to 5 seconds, and do what it says. Webhooks tell you afterwards; this asks first."
        icon={LiveShieldCheck}
        title="Ask your server first"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <span className="skeleton block h-28 w-full rounded-tile" />
        ) : (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {(Object.keys(KINDS) as AuthHookKind[]).map((kind) => {
              const hook = saved(kind);
              return (
                <li
                  className="flex min-w-0 items-center gap-3 py-2.5 pr-3 pl-3.5"
                  key={kind}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">
                      {KINDS[kind].title}
                    </p>
                    <p className="truncate text-[12px] text-muted-foreground">
                      {hook ? (
                        <>
                          <span className="font-geist-mono">{hook.url}</span>
                          {hook.enabled ? "" : " · Off"}
                        </>
                      ) : (
                        KINDS[kind].about
                      )}
                    </p>
                    {hook?.last_error && hook.last_error_at ? (
                      <p className="text-[12px] text-rose-700 dark:text-rose-300">
                        {hook.last_error} {relativeTime(hook.last_error_at)}
                      </p>
                    ) : null}
                  </div>
                  <Button
                    aria-label={`${hook ? "Open" : "Set up"}: ${KINDS[kind].title}`}
                    onClick={() => setOpen(kind)}
                    size="xs"
                    variant="raised"
                  >
                    {hook ? "Open" : "Set up"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsCardBody>
      {open ? (
        <HookDialog
          appId={appId}
          hook={saved(open)}
          kind={open}
          // A new one stays open to show its secret, now with its buttons.
          onChanged={reload}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </SettingsCard>
  );
}

function HookDialog({
  appId,
  kind,
  hook,
  onClose,
  onChanged,
}: {
  appId: string;
  kind: AuthHookKind;
  hook: AuthHook | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [enabled, setEnabled] = useState(hook?.enabled ?? true);
  const [letIn, setLetIn] = useState(hook?.let_in ?? false);
  return (
    <AuthEndpointDialog
      body={{ enabled, let_in: letIn }}
      description={`${KINDS[kind].about} Check the request with verifyHook and answer with JSON, such as {"allow": true}.`}
      icon={LiveShieldCheck}
      onChanged={onChanged}
      onClose={onClose}
      path={`/${appId}/hooks/${kind}`}
      placeholder={`https://example.com/api/auth/before-${kind.replace("_", "-")}`}
      replaceable
      saved={hook}
      secretName={KINDS[kind].secret}
      testResult={(answer) => {
        const said = answer as AuthHookTest;
        if (!said.ok) return { good: false, text: said.error };
        const told = said.message ? `: “${said.message}”` : ".";
        return {
          good: true,
          text: `It works. It ${said.allow ? "let our made-up person in" : "said no to our made-up person"}${told}`,
        };
      }}
      title={KINDS[kind].title}
    >
      <div className="grid gap-2.5 text-[13px]">
        <label
          className="flex cursor-pointer items-center gap-2.5"
          htmlFor="hook-enabled"
        >
          <Checkbox
            id="hook-enabled"
            checked={enabled}
            onCheckedChange={(on) => setEnabled(on === true)}
          />
          Ask it
        </label>
        <label
          className="flex cursor-pointer items-start gap-2.5"
          htmlFor="hook-let-in"
        >
          <Checkbox
            id="hook-let-in"
            checked={letIn}
            className="mt-0.5"
            onCheckedChange={(on) => setLetIn(on === true)}
          />
          <span>
            Let people in when it doesn't answer
            <span className="mt-0.5 block text-[12px] text-muted-foreground">
              Off, nobody gets past while your server is down.
            </span>
          </span>
        </label>
      </div>
    </AuthEndpointDialog>
  );
}
