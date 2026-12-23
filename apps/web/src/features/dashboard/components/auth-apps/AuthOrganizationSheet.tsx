"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { DASH_FIELD, DASH_MENU } from "@/components/dashboard/menu";
import { LiveTrash } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type {
  AuthAppDetail,
  AuthInviteResult,
  AuthOrganization,
  AuthOrganizationInvitation,
  AuthOrganizationMember,
  AuthOrganizationSettings,
  AuthRole,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { AuthField } from "./AuthField";
import {
  AuthOrganizationDomains,
  AuthOrganizationTeams,
} from "./AuthOrganizationGroups";
import { authRoles } from "./AuthOrganizationRules";
import { AUTH_PAGE, AuthPager } from "./AuthPager";
import { hasPages } from "./AuthPages";
import { AuthUserAvatar } from "./AuthUserAvatar";
import { Fact, Section } from "./AuthUserSheet";
import { authRequest, useAuthResource } from "./auth-api";
import { parseEmails } from "./InvitePeopleDialog";

/** One organization: who is in it and as what, and who has been asked. */
export function AuthOrganizationSheet({
  app,
  organization,
  rules,
  onClose,
  onChanged,
}: {
  app: AuthAppDetail;
  organization: AuthOrganization;
  rules: AuthOrganizationSettings;
  onClose: () => void;
  onChanged: () => void;
}) {
  const path = `/${app.id}/organizations/${organization.id}`;
  const roles = authRoles(rules);
  const [shown, setShown] = useState(organization);
  const [offset, setOffset] = useState(0);
  const [form, setForm] = useState<"edit" | "invite" | null>(null);
  const [removing, setRemoving] = useState<AuthOrganizationMember | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const members = useAuthResource<{
    data: AuthOrganizationMember[];
    total: number;
  }>(`${path}/members?offset=${offset}`, "Its people didn't load");
  const invitations = useAuthResource<{ data: AuthOrganizationInvitation[] }>(
    `${path}/invitations`,
    "Its invitations didn't load",
  );

  /** One change at a time. Resolves to whether it worked. */
  async function run(work: () => Promise<unknown>, done: string | null) {
    if (busy) return false;
    setBusy(true);
    try {
      await work();
      if (done) toast.success(done);
      onChanged();
      return true;
    } catch (failure) {
      toast.error(readableError(failure, "Nothing was changed"));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const call = <T,>(part: string, method: string, body?: unknown) =>
    authRequest<T>(`${path}${part}`, "Nothing was changed", { body, method });
  const shared = {
    busy,
    canEdit: app.canEdit,
    change: (part: string, method: string, body: unknown, done: string) =>
      run(() => call(part, method, body), done),
    path,
  };
  const who = (member: AuthOrganizationMember) =>
    member.name || member.email || member.user_id;

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <SheetContent className="dashboard-surface w-full gap-0 overflow-y-auto border-hairline bg-ink font-hanken text-foreground sm:max-w-md">
        <header className="flex items-center gap-3 border-b border-hairline p-5 pr-14">
          <AuthUserAvatar user={{ ...shown, email: null }} />
          <div className="min-w-0">
            <SheetTitle className="truncate text-[15.5px] font-semibold tracking-[-0.015em]">
              {shown.name}
            </SheetTitle>
            <SheetDescription className="truncate font-geist-mono text-[12px]">
              {shown.slug}
            </SheetDescription>
          </div>
        </header>
        <Section
          action={
            app.canEdit ? (
              <Button
                onClick={() => setForm(form === "edit" ? null : "edit")}
                size="xs"
                variant="raised"
              >
                {form === "edit" ? "Cancel" : "Edit"}
              </Button>
            ) : null
          }
          title="Details"
        >
          {form === "edit" ? (
            <EditForm
              busy={busy}
              onSave={async (body) => {
                const saved = await run(
                  async () =>
                    setShown(await call<AuthOrganization>("", "PATCH", body)),
                  "Organization saved",
                );
                if (saved) setForm(null);
              }}
              organization={shown}
            />
          ) : (
            <dl className="grid gap-2.5 text-[13px]">
              <Fact label="Made">{fullTimestamp(shown.created_at)}</Fact>
              <Fact label="ID">
                <code className="truncate font-geist-mono text-[11.5px]">
                  {shown.id}
                </code>
                <CopyButton className="-my-1 shrink-0" text={shown.id} />
              </Fact>
            </dl>
          )}
        </Section>
        <Section
          action={
            app.canEdit ? (
              <Button
                onClick={() => setForm(form === "invite" ? null : "invite")}
                size="xs"
                variant="raised"
              >
                {form === "invite" ? "Cancel" : "Invite people"}
              </Button>
            ) : null
          }
          title="People"
        >
          {form === "invite" ? (
            <InviteForm
              busy={busy}
              onSend={async (emails, role) => {
                let result: AuthInviteResult | null = null;
                await run(async () => {
                  result = await call<AuthInviteResult>(
                    "/invitations",
                    "POST",
                    { emails, role },
                  );
                }, null);
                invitations.reload();
                return result;
              }}
              ready={hasPages(app) || Boolean(app.settings.pages?.sign_up_url)}
              roles={roles}
            />
          ) : null}
          {members.error ? (
            <p className="text-[13px] text-rose-700 dark:text-rose-300">
              {members.error}
            </p>
          ) : !members.data ? (
            <span className="skeleton block h-20 w-full rounded-tile" />
          ) : members.data.data.length ? (
            <ul className="grid gap-3 text-[13px]">
              {members.data.data.map((member) => (
                <li className="flex items-center gap-3" key={member.user_id}>
                  <AuthUserAvatar user={member} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{who(member)}</p>
                    {member.email && member.email !== who(member) ? (
                      <p className="truncate text-[12px] text-muted-foreground">
                        {member.email}
                      </p>
                    ) : null}
                  </div>
                  {app.canEdit ? (
                    <>
                      <RoleSelect
                        className="h-8 w-36 text-[12.5px]"
                        disabled={busy}
                        label={`Role of ${who(member)}`}
                        onChange={(role) =>
                          void run(
                            () =>
                              call(`/members/${member.user_id}`, "PATCH", {
                                role,
                              }),
                            `${who(member)}'s role changed`,
                          ).then(members.reload)
                        }
                        roles={roles}
                        value={member.role}
                      />
                      <Button
                        aria-label={`Take out ${who(member)}`}
                        data-icon-trigger
                        disabled={busy}
                        onClick={() => setRemoving(member)}
                        size="icon-sm"
                        variant="quiet"
                      >
                        <LiveTrash className="size-3.5" />
                      </Button>
                    </>
                  ) : (
                    <span className="text-[12px] text-muted-foreground">
                      {roles.find(({ key }) => key === member.role)?.name ||
                        member.role}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              Nobody is in it yet.
            </p>
          )}
          {members.data && members.data.total > AUTH_PAGE ? (
            <div className="-mx-5 mt-4 -mb-5">
              <AuthPager
                loading={members.loading}
                offset={offset}
                onMove={setOffset}
                shown={members.data.data.length}
                total={members.data.total}
              />
            </div>
          ) : null}
        </Section>
        {invitations.data?.data.length ? (
          <Section title="Invited">
            <ul className="grid gap-2.5 text-[13px]">
              {invitations.data.data.map((one) => (
                <li className="flex items-center gap-3" key={one.id}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{one.email}</p>
                    <p className="text-[12px] text-muted-foreground">
                      {roles.find(({ key }) => key === one.role)?.name ||
                        one.role}
                      , sent {relativeTime(one.sent_at)}
                    </p>
                  </div>
                  {app.canEdit ? (
                    <Button
                      aria-label={`Take back ${one.email}'s invitation`}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => call(`/invitations/${one.id}`, "DELETE"),
                          "Invitation taken back",
                        ).then(invitations.reload)
                      }
                      size="xs"
                      variant="raised"
                    >
                      Take back
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        {rules.teams ? (
          <AuthOrganizationTeams
            {...shared}
            members={members.data?.data ?? []}
            onMembersChanged={members.reload}
          />
        ) : null}
        {rules.email_domains ? (
          <AuthOrganizationDomains
            {...shared}
            roleName={(key) =>
              roles.find((role) => role.key === key)?.name || key
            }
            roleSelect={(value, onChange) => (
              <RoleSelect
                className="w-full"
                label="Role they get"
                onChange={onChange}
                roles={roles}
                value={value}
              />
            )}
          />
        ) : null}
        {app.canEdit ? (
          <div className="mt-auto border-t border-hairline p-5">
            <Button
              disabled={busy}
              onClick={() => setDeleting(true)}
              size="sm"
              variant="danger"
            >
              Delete organization
            </Button>
          </div>
        ) : null}
        <ConfirmDialog
          busy={busy}
          confirmLabel="Take out"
          description="They lose it within a minute, and keep their account."
          onConfirm={async () => {
            if (!removing) return;
            const gone = await run(
              () => call(`/members/${removing.user_id}`, "DELETE"),
              `${who(removing)} was taken out`,
            );
            if (!gone) return;
            setRemoving(null);
            members.reload();
          }}
          onOpenChange={() => setRemoving(null)}
          open={removing !== null}
          title={`Take ${removing ? who(removing) : "them"} out of ${shown.name}?`}
        />
        <ConfirmDialog
          busy={busy}
          confirmLabel="Delete organization"
          description="It's gone for everyone in it, with its roles and invitations. Their accounts stay. What your app stored for it is yours to remove."
          onConfirm={async () => {
            if (
              await run(() => call("", "DELETE"), `${shown.name} was deleted`)
            )
              onClose();
          }}
          onOpenChange={() => setDeleting(false)}
          open={deleting}
          title={`Delete ${shown.name}?`}
        />
      </SheetContent>
    </Sheet>
  );
}

function RoleSelect({
  roles,
  value,
  onChange,
  label,
  id,
  disabled,
  className,
}: {
  roles: AuthRole[];
  value: string;
  onChange: (role: string) => void;
  label?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  // One that was removed since still shows as what they have.
  const all = roles.some(({ key }) => key === value)
    ? roles
    : [...roles, { key: value, name: value, permissions: [] }];
  return (
    <Select disabled={disabled} onValueChange={onChange} value={value}>
      <SelectTrigger
        aria-label={label}
        className={cn(DASH_FIELD, className)}
        id={id}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className={DASH_MENU}>
        {all.map(({ key, name }) => (
          <SelectItem key={key} value={key}>
            {name || key}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function EditForm({
  organization,
  busy,
  onSave,
}: {
  organization: AuthOrganization;
  busy: boolean;
  onSave: (body: {
    name: string;
    slug: string;
    image_url: string;
  }) => Promise<void>;
}) {
  const [name, setName] = useState(organization.name);
  const [slug, setSlug] = useState(organization.slug);
  const [image, setImage] = useState(organization.image_url ?? "");
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave({ image_url: image, name, slug });
      }}
    >
      <AuthField
        id="organization-edit-name"
        label="Name"
        maxLength={64}
        onChange={setName}
        required
        value={name}
      />
      <AuthField
        hint="Lowercase letters, numbers and dashes, for addresses in your app."
        id="organization-edit-slug"
        label="Short name"
        maxLength={48}
        mono
        onChange={setSlug}
        required
        value={slug}
      />
      <AuthField
        id="organization-edit-image"
        label="Picture address"
        mono
        onChange={setImage}
        optional
        placeholder="https://"
        value={image}
      />
      <Button
        className="justify-self-start"
        disabled={busy}
        size="sm"
        type="submit"
        variant="hero"
      >
        {busy ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

function InviteForm({
  roles,
  busy,
  ready,
  onSend,
}: {
  roles: AuthRole[];
  busy: boolean;
  /** The app has a page for the link in the email to open. */
  ready: boolean;
  onSend: (emails: string[], role: string) => Promise<AuthInviteResult | null>;
}) {
  const [text, setText] = useState("");
  const [role, setRole] = useState("member");
  const [result, setResult] = useState<AuthInviteResult | null>(null);
  const [sending, setSending] = useState(false);
  const emails = parseEmails(text);
  return (
    <form
      className="mb-5 grid gap-4 rounded-tile border border-hairline p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !ready || !emails.length) return;
        setSending(true);
        const sent = await onSend(emails, role);
        setSending(false);
        if (!sent) return;
        setResult(sent);
        // Leave only what needs another look.
        setText(sent.skipped.map(({ email }) => email).join("\n"));
      }}
    >
      <div className="grid gap-2">
        <Label className="text-xs" htmlFor="organization-invite">
          Email addresses
        </Label>
        <Textarea
          className={cn(
            DASH_FIELD,
            "h-auto min-h-20 py-2.5 font-geist-mono md:text-[12.5px]",
          )}
          id="organization-invite"
          onChange={(event) => setText(event.target.value)}
          placeholder={"ada@example.com\ngrace@example.com"}
          spellCheck={false}
          value={text}
        />
      </div>
      <div className="grid gap-2">
        <Label className="text-xs" htmlFor="organization-invite-role">
          Role
        </Label>
        <RoleSelect
          className="w-full"
          id="organization-invite-role"
          onChange={setRole}
          roles={roles}
          value={role}
        />
      </div>
      {result ? (
        <div className="grid gap-1 text-[12.5px]" role="status">
          {result.invited.length ? (
            <p>Invited {result.invited.join(", ")}.</p>
          ) : null}
          {result.skipped.map(({ email, reason }) => (
            <p className="text-amber-700 dark:text-amber-300" key={email}>
              {email}: {reason}
            </p>
          ))}
        </div>
      ) : null}
      {ready ? null : (
        <p className="text-[12.5px] text-amber-700 dark:text-amber-300">
          Invitations open your app's own page. Add its address under Keys and
          URLs first.
        </p>
      )}
      <Button
        className="justify-self-start"
        disabled={busy || !ready || !emails.length}
        size="sm"
        type="submit"
        variant="hero"
      >
        {sending ? "Sending…" : "Send"}
      </Button>
    </form>
  );
}
