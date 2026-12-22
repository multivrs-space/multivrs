"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import type { AnimatedIcon } from "@/components/icons/animated";
import {
  LiveGlobe,
  LiveListFilter,
  LiveMailPlus,
  LiveMailQuestion,
  LiveShieldAlert,
  LiveUsersRound,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { AuthRules } from "./AuthRules";
import { useAuthSettings } from "./auth-api";

type Mode = AuthAppDetail["settings"]["restrictions"]["mode"];

const MODES: {
  value: Mode;
  icon: AnimatedIcon;
  label: string;
  description: string;
  done: string;
}[] = [
  {
    description: "Anyone can create an account, unless they're blocked below.",
    done: "Anyone can sign up",
    icon: LiveGlobe,
    label: "Open",
    value: "public",
  },
  {
    description:
      "Nobody can sign up yet. They leave their email, and you let them in when you're ready.",
    done: "The waitlist is on",
    icon: LiveUsersRound,
    label: "Waitlist",
    value: "waitlist",
  },
  {
    description: "Only people you invite, or list below, can create one.",
    done: "Only people you invite can sign up",
    icon: LiveMailPlus,
    label: "Invite only",
    value: "restricted",
  },
];

/** Who may create an account. People already in are never affected. */
export function AuthAccess({
  app,
  href,
}: {
  app: AuthAppDetail;
  href: string;
}) {
  const { busy, save } = useAuthSettings(app.id);
  const [rules, setRules] = useState(app.settings.restrictions);

  async function change(
    patch: Partial<typeof rules>,
    done: string,
  ): Promise<boolean> {
    const before = rules;
    setRules({ ...rules, ...patch });
    const saved = await save({ restrictions: patch }, done);
    setRules(saved ? saved.restrictions : before);
    return saved !== null;
  }

  return (
    <div className="grid gap-5">
      <fieldset className="grid gap-3 md:grid-cols-3" disabled={busy}>
        <legend className="sr-only">Who can sign up</legend>
        {MODES.map(({ value, icon: Icon, label, description, done }) => {
          const on = rules.mode === value;
          return (
            <label
              className={cn(
                "surface-card relative cursor-pointer rounded-card p-5 has-focus-visible:ring-2 has-focus-visible:ring-ring",
                on && "outline-[1.5px] -outline-offset-1 outline-primary/70",
              )}
              data-icon-trigger
              key={value}
            >
              <input
                checked={on}
                className="absolute top-5 right-5 size-4 accent-primary outline-none"
                name="mode"
                onChange={() => void change({ mode: value }, done)}
                type="radio"
              />
              <span
                className={cn(
                  "surface-inset grid size-9 place-items-center rounded-tile",
                  on ? "text-primary" : "text-muted-foreground",
                )}
              >
                <Icon className="size-4" strokeWidth={1.75} />
              </span>
              <span className="mt-4 block text-[15px] font-semibold tracking-[-0.015em]">
                {label}
              </span>
              <span className="mt-1 block text-[12.5px] leading-relaxed text-muted-foreground">
                {description}
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="text-[12.5px] text-muted-foreground">
        This is about new accounts. People who already have one can always sign
        in.
        {rules.mode === "public" ? null : (
          <>
            {" "}
            <a
              className="text-foreground underline underline-offset-4"
              href={`${href}?view=invitations`}
            >
              {rules.mode === "waitlist"
                ? "See who is waiting"
                : "Invite people"}
            </a>
          </>
        )}
      </p>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        {rules.mode === "public" ? null : (
          <ListCard
            busy={busy}
            description="They can sign up without an invitation."
            entries={rules.allowlist}
            icon={LiveListFilter}
            id="allowlist"
            onSave={(allowlist) => change({ allowlist }, "Allowed list saved")}
            title="Always allowed"
          />
        )}
        <ListCard
          busy={busy}
          description="They can't create an account, even with an invitation."
          entries={rules.blocklist}
          icon={LiveShieldAlert}
          id="blocklist"
          onSave={(blocklist) => change({ blocklist }, "Blocked list saved")}
          title="Never allowed"
        />
        <SettingsCard id="disposable">
          <SettingsCardBody
            aside={
              <Switch
                aria-label="Block temporary email addresses"
                checked={rules.block_disposable_emails}
                disabled={busy}
                onCheckedChange={(value) =>
                  void change(
                    { block_disposable_emails: value },
                    value
                      ? "Temporary addresses are blocked"
                      : "Temporary addresses are allowed",
                  )
                }
              />
            }
            description="Refuse sign-ups from well-known throwaway inboxes."
            icon={LiveMailQuestion}
            title="Block temporary email addresses"
          />
        </SettingsCard>
        <AuthRules app={app} />
      </div>
    </div>
  );
}

function parse(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function ListCard({
  id,
  icon,
  title,
  description,
  entries,
  busy,
  onSave,
}: {
  id: string;
  icon: AnimatedIcon;
  title: string;
  description: string;
  entries: string[];
  busy: boolean;
  onSave: (entries: string[]) => Promise<boolean>;
}) {
  // Null until someone types, so a saved list shows as it was stored.
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft === null ? entries : parse(draft);
  const changed = parsed.join("\n") !== entries.join("\n");
  const count = parsed.length;

  return (
    <SettingsCard id={id}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (changed && !busy && (await onSave(parsed))) setDraft(null);
        }}
      >
        <SettingsCardBody description={description} icon={icon} title={title}>
          <Textarea
            aria-label={title}
            className={cn(
              DASH_FIELD,
              "h-auto max-h-72 min-h-24 py-2.5 font-geist-mono md:text-[12.5px]",
            )}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={"pat@example.com\n@example.com"}
            spellCheck={false}
            value={draft ?? entries.join("\n")}
          />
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
          helperText={`One per line. Use @example.com for everyone at a domain. ${count} ${count === 1 ? "entry" : "entries"}.`}
        />
      </form>
    </SettingsCard>
  );
}
