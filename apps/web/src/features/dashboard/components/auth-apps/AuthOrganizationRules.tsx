"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import {
  LiveAtSign,
  LiveKeyRound,
  LiveNetwork,
  LivePlus,
  LiveShieldCheck,
  LiveTrash,
  LiveUsers,
  LiveUsersRound,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthOrganizationSettings,
  AuthRole,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { AuthField } from "./AuthField";

/** What the components in the app look for. Every app has these. */
const BUILT_IN: Record<string, string> = {
  "members:manage": "Invite people, change roles and take people out",
  "organization:manage": "Change its name and picture",
};

type Change = (
  patch: Partial<AuthOrganizationSettings>,
  done: string,
) => Promise<boolean>;

/** Every role, ours first, as people will see them. */
export function authRoles({ roles }: AuthOrganizationSettings): AuthRole[] {
  const member = roles.find(({ key }) => key === "member");
  return [
    { key: "admin", name: "Admin", permissions: [] },
    member
      ? { ...member, name: member.name || "Member" }
      : { key: "member", name: "Member", permissions: [] },
    ...roles.filter((role) => role !== member),
  ];
}

/** Who can make one, what your app lets people do, and which role may. */
export function AuthOrganizationRules({
  rules,
  busy,
  onChange,
}: {
  rules: AuthOrganizationSettings;
  busy: boolean;
  onChange: Change;
}) {
  const [stopping, setStopping] = useState(false);
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Roles busy={busy} onChange={onChange} rules={rules} />
      <Permissions busy={busy} onChange={onChange} rules={rules} />
      <SettingsCard id="organization-creation">
        <SettingsCardBody
          aside={
            <Switch
              aria-label="People can create organizations"
              checked={rules.people_can_create}
              disabled={busy}
              onCheckedChange={(value) =>
                void onChange(
                  { people_can_create: value },
                  value
                    ? "People can create organizations"
                    : "Only you can create organizations",
                )
              }
            />
          }
          description="Off, only this dashboard and your server can make one."
          icon={LiveUsersRound}
          title="People can create organizations"
        />
      </SettingsCard>
      <SettingsCard id="organization-teams">
        <SettingsCardBody
          aside={
            <Switch
              aria-label="Teams"
              checked={rules.teams === true}
              disabled={busy}
              onCheckedChange={(value) =>
                void onChange(
                  { teams: value },
                  value ? "Teams are on" : "Teams are off",
                )
              }
            />
          }
          description="Organizations can put their people in teams, such as Design or Support. Your code sees them in the token."
          icon={LiveUsers}
          title="Teams"
        />
      </SettingsCard>
      <SettingsCard id="organization-domains">
        <SettingsCardBody
          aside={
            <Switch
              aria-label="Joining by email domain"
              checked={rules.email_domains === true}
              disabled={busy}
              onCheckedChange={(value) =>
                void onChange(
                  { email_domains: value },
                  value
                    ? "Organizations can add their email domain"
                    : "Joining by email domain is off",
                )
              }
            />
          }
          description="An organization proves a domain such as acme.com is its own, and people with an address there join without an invitation."
          icon={LiveAtSign}
          title="Joining by email domain"
        />
      </SettingsCard>
      <SettingsCard id="organizations-off">
        <SettingsCardBody
          aside={
            <Button
              disabled={busy}
              onClick={() => setStopping(true)}
              size="sm"
              variant="raised"
            >
              Turn off
            </Button>
          }
          description="Your app's components hide them and tokens stop naming one. Nothing is deleted."
          icon={LiveNetwork}
          title="Turn off organizations"
        />
      </SettingsCard>
      <ConfirmDialog
        busy={busy}
        confirmLabel="Turn off"
        description="Anything in your app that checks someone's role or permission will refuse everyone within a minute. The organizations and their people are kept, and come back when you turn this on again."
        onConfirm={() =>
          void onChange({ enabled: false }, "Organizations are off")
        }
        onOpenChange={() => setStopping(false)}
        open={stopping}
        title="Turn off organizations?"
      />
    </div>
  );
}

function Roles({
  rules,
  busy,
  onChange,
}: {
  rules: AuthOrganizationSettings;
  busy: boolean;
  onChange: Change;
}) {
  const [editing, setEditing] = useState<AuthRole | "new" | null>(null);
  const [removing, setRemoving] = useState<AuthRole | null>(null);
  const others = (role: AuthRole) =>
    rules.roles.filter(({ key }) => key !== role.key);

  return (
    <SettingsCard id="organization-roles">
      <SettingsCardBody
        description="Everyone in an organization has one. Whoever creates it is its admin."
        icon={LiveShieldCheck}
        title="Roles"
      >
        <ul className="divide-y divide-hairline rounded-tile border border-hairline">
          {authRoles(rules).map((role) => (
            <li
              className="flex min-w-0 items-center gap-2 py-2 pr-2 pl-3.5"
              key={role.key}
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium">
                  {role.name || role.key}
                  <code className="ml-2 font-geist-mono text-[11.5px] font-normal text-muted-foreground">
                    {role.key}
                  </code>
                </p>
                <p className="truncate text-[12px] text-muted-foreground">
                  {role.key === "admin"
                    ? "Can do everything"
                    : role.permissions.join(", ") || "No permissions"}
                </p>
              </div>
              {role.key === "admin" ? null : (
                <Button
                  aria-label={`Edit ${role.name || role.key}`}
                  disabled={busy}
                  onClick={() => setEditing(role)}
                  size="xs"
                  variant="raised"
                >
                  Edit
                </Button>
              )}
              {role.key === "admin" || role.key === "member" ? null : (
                <Button
                  aria-label={`Remove ${role.name || role.key}`}
                  data-icon-trigger
                  disabled={busy}
                  onClick={() => setRemoving(role)}
                  size="icon-sm"
                  variant="quiet"
                >
                  <LiveTrash className="size-3.5" />
                </Button>
              )}
            </li>
          ))}
        </ul>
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
            Add role
          </Button>
        }
        helperText="Changes reach people's tokens within a minute."
      />
      {editing ? (
        <RoleDialog
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (role) => {
            // In place, so the order people see stays.
            const roles = rules.roles.some(({ key }) => key === role.key)
              ? rules.roles.map((one) => (one.key === role.key ? role : one))
              : [...rules.roles, role];
            if (await onChange({ roles }, "Role saved")) setEditing(null);
          }}
          permissions={rules.permissions}
          role={editing === "new" ? null : editing}
          taken={authRoles(rules).map(({ key }) => key)}
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Remove"
        description="People who have it stay in their organizations, with no permissions, until someone gives them another role."
        onConfirm={async () => {
          if (!removing) return;
          if (await onChange({ roles: others(removing) }, "Role removed"))
            setRemoving(null);
        }}
        onOpenChange={() => setRemoving(null)}
        open={removing !== null}
        title={`Remove ${removing?.name || removing?.key}?`}
      />
    </SettingsCard>
  );
}

function RoleDialog({
  role,
  permissions,
  taken,
  busy,
  onClose,
  onSave,
}: {
  role: AuthRole | null;
  permissions: string[];
  taken: string[];
  busy: boolean;
  onClose: () => void;
  onSave: (role: AuthRole) => Promise<void>;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [chosen, setChosen] = useState(role?.permissions ?? []);
  const key =
    role?.key ??
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const clash = !role && taken.includes(key);
  const ready = key.length >= 2 && name.trim() !== "" && !clash;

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
            if (ready && !busy)
              void onSave({ key, name: name.trim(), permissions: chosen });
          }}
        >
          <DashDialogHeader
            description="People can only give others a role that allows no more than their own."
            icon={LiveShieldCheck}
            title={role ? `Edit ${role.name || role.key}` : "Add a role"}
          />
          <AuthField
            hint={
              clash
                ? "There's a role with that name already."
                : key
                  ? `Your code sees it as ${key}. That can't change later.`
                  : "Such as Billing or Editor."
            }
            id="role-name"
            label="Name"
            maxLength={40}
            onChange={setName}
            value={name}
          />
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-xs font-medium">What it can do</legend>
            {[...Object.keys(BUILT_IN), ...permissions].map((permission) => (
              <label
                className="flex cursor-pointer items-center gap-2.5 text-[13px]"
                htmlFor={`permission-${permission}`}
                key={permission}
              >
                <Checkbox
                  checked={chosen.includes(permission)}
                  id={`permission-${permission}`}
                  onCheckedChange={(on) =>
                    setChosen((current) =>
                      on === true
                        ? [...current, permission]
                        : current.filter((other) => other !== permission),
                    )
                  }
                />
                {BUILT_IN[permission] ? (
                  <span className="flex-1">{BUILT_IN[permission]}</span>
                ) : null}
                <code
                  className={cn(
                    "font-geist-mono text-[11.5px]",
                    BUILT_IN[permission] && "text-muted-foreground",
                  )}
                >
                  {permission}
                </code>
              </label>
            ))}
          </fieldset>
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

function Permissions({
  rules,
  busy,
  onChange,
}: {
  rules: AuthOrganizationSettings;
  busy: boolean;
  onChange: Change;
}) {
  // Null until someone types, so the saved list shows as it was stored.
  const [draft, setDraft] = useState<string | null>(null);
  const typed = [
    ...new Set((draft ?? "").split(/[\s,;]+/).filter(Boolean)),
  ].sort();
  const changed =
    draft !== null && typed.join("\n") !== rules.permissions.join("\n");

  return (
    <SettingsCard id="organization-permissions">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!changed || busy) return;
          // A role can't keep one that's gone.
          const known = new Set([...typed, ...Object.keys(BUILT_IN)]);
          const roles = rules.roles.map((role) => ({
            ...role,
            permissions: role.permissions.filter((one) => known.has(one)),
          }));
          const patch = { permissions: typed, roles };
          if (await onChange(patch, "Permissions saved")) setDraft(null);
        }}
      >
        <SettingsCardBody
          description="Things only some people may do in your app. Give them to roles, then check them in your code."
          icon={LiveKeyRound}
          title="Your app's permissions"
        >
          <Textarea
            aria-label="Your app's permissions"
            className={cn(
              DASH_FIELD,
              "h-auto max-h-72 min-h-24 py-2.5 font-geist-mono md:text-[12.5px]",
            )}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={"invoices:read\ninvoices:write"}
            spellCheck={false}
            value={draft ?? rules.permissions.join("\n")}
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
          helperText="One per line, up to 30. Removing one takes it from every role."
        />
      </form>
    </SettingsCard>
  );
}
