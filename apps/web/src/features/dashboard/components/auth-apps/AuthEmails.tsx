"use client";

import { useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { LiveMail, LiveUserRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import {
  SettingsBadge,
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import {
  AUTH_EMAIL_KINDS,
  type AuthAppDetail,
  type AuthAppSettings,
  type AuthEmailKind,
  type AuthEmailTemplate,
} from "@/features/dashboard/types/auth-app.types";
import { AuthEmailSenderCard } from "./AuthEmailSenderCard";
import { AuthField } from "./AuthField";
import { MethodRow } from "./AuthMethodParts";
import { useAuthSettings } from "./auth-api";

type Emails = NonNullable<AuthAppSettings["emails"]>;
const NONE: Emails = { from_name: null, reply_to: null, templates: {} };

/** What each is for, and one to start from. */
const KINDS: Record<
  AuthEmailKind,
  { title: string; description: string; start: AuthEmailTemplate }
> = {
  change_email: {
    description: "Proves a new address before it replaces the old one.",
    start: {
      body: "Your code to change your email address:\n\n{{code}}\n\nIt works for 10 minutes. If you didn't ask for this, you can ignore it.",
      subject: "{{code}} is your {{app}} code",
    },
    title: "Change of address",
  },
  invitation: {
    description: "When you invite someone, or let them in from the waitlist.",
    start: {
      body: "You're invited to {{app}}. Create your account with this email address.\n\n{{button}}",
      subject: "You're invited to {{app}}",
    },
    title: "Invitation",
  },
  reset_password: {
    description: "The code for people who forgot their password.",
    start: {
      body: "Your code to choose a new password:\n\n{{code}}\n\nIt works for 10 minutes. If you didn't ask for this, you can ignore it.",
      subject: "{{code}} is your {{app}} reset code",
    },
    title: "Password reset",
  },
  sign_in: {
    description: "The code or link people sign in with.",
    start: {
      body: "Welcome back to {{app}}.\n\n{{button}}\n\n{{code}}\n\nThis works for 10 minutes. If you didn't ask for it, you can ignore it.",
      subject: "Sign in to {{app}}",
    },
    title: "Sign in",
  },
  verify_email: {
    description: "Proves a new account's address.",
    start: {
      body: "Welcome to {{app}}. Verify your email address to finish.\n\n{{button}}\n\n{{code}}\n\nThis works for 10 minutes.",
      subject: "Verify your email for {{app}}",
    },
    title: "Verify an address",
  },
};

/** What an app's emails say and who they're from. */
export function AuthEmails({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [emails, setEmails] = useState<Emails>(app.settings.emails ?? NONE);
  const [editing, setEditing] = useState<AuthEmailKind | null>(null);

  async function store(next: Emails, done: string) {
    const saved = await save({ emails: next }, done);
    if (saved) setEmails(saved.emails ?? NONE);
    return saved !== null;
  }

  return (
    <>
      <FromCard busy={busy} emails={emails} onSave={store} />
      <AuthEmailSenderCard appId={app.id} />
      <SettingsCard id="email-templates">
        <SettingsCardBody
          description="Ours follow each person's language. Yours are sent as you write them, in every language. Emails about security, such as a changed password, always stay ours."
          icon={LiveMail}
          title="What they say"
        />
        <ul className="divide-y divide-hairline border-t border-hairline bg-foreground/[0.015]">
          {AUTH_EMAIL_KINDS.map((kind) => (
            <MethodRow
              badge={
                emails.templates[kind] ? (
                  <SettingsBadge>Yours</SettingsBadge>
                ) : null
              }
              control={
                <Button
                  onClick={() => setEditing(kind)}
                  size="xs"
                  variant="raised"
                >
                  Edit
                </Button>
              }
              description={KINDS[kind].description}
              key={kind}
              title={KINDS[kind].title}
            />
          ))}
        </ul>
      </SettingsCard>
      {editing ? (
        <TemplateDialog
          busy={busy}
          kind={editing}
          onClose={() => setEditing(null)}
          onSave={async (template) => {
            const { [editing]: _old, ...rest } = emails.templates;
            const done = await store(
              {
                ...emails,
                templates: template ? { ...rest, [editing]: template } : rest,
              },
              template ? "Email saved" : "Back to our wording",
            );
            if (done) setEditing(null);
          }}
          saved={emails.templates[editing] ?? null}
        />
      ) : null}
    </>
  );
}

function FromCard({
  emails,
  busy,
  onSave,
}: {
  emails: Emails;
  busy: boolean;
  onSave: (emails: Emails, done: string) => Promise<boolean>;
}) {
  const [name, setName] = useState(emails.from_name ?? "");
  const [reply, setReply] = useState(emails.reply_to ?? "");
  const changed =
    name.trim() !== (emails.from_name ?? "") ||
    reply.trim() !== (emails.reply_to ?? "");
  return (
    <SettingsCard id="email-from">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!changed || busy) return;
          void onSave(
            {
              ...emails,
              from_name: name.trim() || null,
              reply_to: reply.trim() || null,
            },
            "Saved",
          );
        }}
      >
        <SettingsCardBody
          description="The name in someone's inbox, and where their reply goes."
          icon={LiveUserRound}
          title="Who they're from"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <AuthField
              id="email-from-name"
              label="Sender name"
              maxLength={80}
              onChange={setName}
              optional
              placeholder="Acme"
              value={name}
            />
            <AuthField
              id="email-reply-to"
              label="Replies go to"
              maxLength={320}
              onChange={setReply}
              optional
              placeholder="help@example.com"
              type="email"
              value={reply}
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
          helperText="Without a reply address, replies aren't read."
        />
      </form>
    </SettingsCard>
  );
}

function TemplateDialog({
  kind,
  saved,
  busy,
  onClose,
  onSave,
}: {
  kind: AuthEmailKind;
  saved: AuthEmailTemplate | null;
  busy: boolean;
  onClose: () => void;
  onSave: (template: AuthEmailTemplate | null) => Promise<void>;
}) {
  const { title, start } = KINDS[kind];
  const [subject, setSubject] = useState(saved?.subject ?? start.subject);
  const [body, setBody] = useState(saved?.body ?? start.body);
  const ready = subject.trim() && body.trim();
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
            if (ready && !busy) {
              void onSave({ body: body.trim(), subject: subject.trim() });
            }
          }}
        >
          <DashDialogHeader
            description="Plain words are all it takes: the layout, logo and button colour come from Branding."
            icon={LiveMail}
            title={title}
          />
          <AuthField
            id="email-subject"
            label="Subject"
            maxLength={200}
            onChange={setSubject}
            value={subject}
          />
          <AuthField
            hint={
              kind === "invitation"
                ? "An empty line starts a paragraph. {{button}} is the link; {{app}} is your app's name."
                : kind === "sign_in" || kind === "verify_email"
                  ? "An empty line starts a paragraph. {{code}} and {{button}} show when that way of signing in is on; {{app}} is your app's name."
                  : "An empty line starts a paragraph. {{code}} is the six digits; {{app}} is your app's name."
            }
            id="email-body"
            label="Message"
            lines={10}
            maxLength={5000}
            onChange={setBody}
            value={body}
          />
          <DialogFooter className="gap-2">
            {saved ? (
              <Button
                className="sm:mr-auto"
                disabled={busy}
                onClick={() => void onSave(null)}
                size="sm"
                type="button"
                variant="quiet"
              >
                Use ours
              </Button>
            ) : null}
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
