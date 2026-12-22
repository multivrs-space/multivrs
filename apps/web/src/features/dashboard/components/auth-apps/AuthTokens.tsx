"use client";

import { useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import {
  LiveKeyRound,
  LivePlugZap,
  LivePlus,
  LiveTrash,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthAppDetail,
  AuthTokenTemplate,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { AuthField } from "./AuthField";
import { useAuthSettings } from "./auth-api";

const EXAMPLE = '{\n  "role": "{{user.public_metadata.role}}"\n}';

/** The JSON object someone typed, or null if it isn't one. */
function readClaims(text: string): Record<string, unknown> | null {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const show = (claims: Record<string, unknown> | undefined) =>
  claims && Object.keys(claims).length ? JSON.stringify(claims, null, 2) : "";

/** What tokens say beyond who someone is, and tokens for other services. */
export function AuthTokens({ app }: { app: AuthAppDetail }) {
  return (
    <>
      <SessionClaims app={app} />
      <TokenTemplates app={app} />
    </>
  );
}

function ClaimsField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Textarea
      aria-invalid={readClaims(value) === null}
      aria-label={label}
      className={cn(
        DASH_FIELD,
        "h-auto max-h-80 min-h-28 py-2.5 font-geist-mono md:text-[12.5px]",
      )}
      id={id}
      onChange={(event) => onChange(event.target.value)}
      placeholder={EXAMPLE}
      spellCheck={false}
      value={value}
    />
  );
}

function SessionClaims({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState(show(app.settings.claims));
  const [text, setText] = useState(stored);
  const claims = readClaims(text);

  return (
    <SettingsCard id="claims">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!claims || text === stored || busy) return;
          const saved = await save({ claims }, "Token claims saved");
          if (!saved) return;
          setStored(show(saved.claims));
          setText(show(saved.claims));
        }}
      >
        <SettingsCardBody
          description="Extra facts in every access token, so your code can read them without asking us. Private metadata can't go here: people can read their own token."
          icon={LiveKeyRound}
          title="What tokens say"
        >
          <ClaimsField
            id="session-claims"
            label="Token claims"
            onChange={setText}
            value={text}
          />
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={!claims || text === stored || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          }
          helperText={
            claims ? (
              <>
                Use {"{{user.id}}"}, {"{{user.email}}"}, {"{{user.name}}"} or
                anything in {"{{user.public_metadata}}"}. New tokens have it
                within a minute.
              </>
            ) : (
              <span className="text-destructive" role="alert">
                This isn't a JSON object yet.
              </span>
            )
          }
        />
      </form>
    </SettingsCard>
  );
}

function TokenTemplates({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [templates, setTemplates] = useState(
    app.settings.token_templates ?? [],
  );
  const [editing, setEditing] = useState<AuthTokenTemplate | "new" | null>(
    null,
  );

  async function store(next: AuthTokenTemplate[], done: string) {
    const saved = await save({ token_templates: next }, done);
    if (saved) setTemplates(saved.token_templates ?? []);
    return saved !== null;
  }

  return (
    <SettingsCard id="token-templates">
      <SettingsCardBody
        description="A token made for another service, such as a database that checks who is asking. Your app gets one with getToken({ template: … })."
        icon={LivePlugZap}
        title="Tokens for other services"
      >
        {templates.length ? (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {templates.map((template) => (
              <li
                className="flex min-w-0 items-center gap-2 py-2 pr-2 pl-3.5"
                key={template.name}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-geist-mono text-[12.5px]">
                    {template.name}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    For {template.audience}, {template.seconds} seconds
                  </p>
                </div>
                <Button
                  disabled={busy}
                  onClick={() => setEditing(template)}
                  size="xs"
                  variant="raised"
                >
                  Edit
                </Button>
                <Button
                  aria-label={`Remove ${template.name}`}
                  data-icon-trigger
                  disabled={busy}
                  onClick={() =>
                    void store(
                      templates.filter((other) => other !== template),
                      "Template removed",
                    )
                  }
                  size="icon-sm"
                  variant="quiet"
                >
                  <LiveTrash className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">None yet.</p>
        )}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <Button
            data-icon-trigger
            onClick={() => setEditing("new")}
            size="sm"
            variant="raised"
          >
            <LivePlus strokeWidth={2} />
            Add template
          </Button>
        }
        helperText="The other service checks them with your public keys, at your issuer's /.well-known/jwks.json."
      />
      {editing ? (
        <TemplateDialog
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (next) => {
            const list =
              editing === "new"
                ? [...templates, next]
                : templates.map((one) => (one === editing ? next : one));
            if (await store(list, "Template saved")) setEditing(null);
          }}
          template={editing === "new" ? null : editing}
        />
      ) : null}
    </SettingsCard>
  );
}

function TemplateDialog({
  template,
  busy,
  onClose,
  onSave,
}: {
  template: AuthTokenTemplate | null;
  busy: boolean;
  onClose: () => void;
  onSave: (template: AuthTokenTemplate) => Promise<void>;
}) {
  const [name, setName] = useState(template?.name ?? "");
  const [audience, setAudience] = useState(template?.audience ?? "");
  const [seconds, setSeconds] = useState(String(template?.seconds ?? 60));
  const [text, setText] = useState(show(template?.claims));
  const claims = readClaims(text);
  const life = Number(seconds);
  const ready =
    !!claims && !!name.trim() && !!audience.trim() && Number.isInteger(life);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || !claims || busy) return;
            void onSave({
              audience: audience.trim(),
              claims,
              name: name.trim(),
              seconds: life,
            });
          }}
        >
          <DashDialogHeader
            description="Only signed-in people can get one, and only about themselves."
            icon={LivePlugZap}
            title={template ? "Edit template" : "Add a template"}
          />
          <AuthField
            hint="What your code asks for."
            id="template-name"
            label="Name"
            maxLength={40}
            mono
            onChange={setName}
            placeholder="database"
            value={name}
          />
          <AuthField
            hint="The aud the other service expects."
            id="template-audience"
            label="Who it's for"
            maxLength={300}
            mono
            onChange={setAudience}
            placeholder="authenticated"
            value={audience}
          />
          <AuthField
            id="template-seconds"
            label="Seconds it lasts"
            onChange={setSeconds}
            type="number"
            value={seconds}
          />
          <div className="grid gap-2">
            <label className="text-xs font-medium" htmlFor="template-claims">
              What it says
            </label>
            <ClaimsField
              id="template-claims"
              label="What it says"
              onChange={setText}
              value={text}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button
              disabled={busy}
              onClick={onClose}
              size="sm"
              type="button"
              variant="quiet"
            >
              Cancel
            </Button>
            <Button
              disabled={!ready || busy}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
