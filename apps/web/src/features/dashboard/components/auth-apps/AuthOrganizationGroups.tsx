"use client";

import { type ReactNode, useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { DASH_FIELD, DASH_MENU } from "@/components/dashboard/menu";
import { LiveTrash } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  AuthOrganizationDomain,
  AuthOrganizationMember,
  AuthTeam,
} from "@/features/dashboard/types/auth-app.types";
import { AuthField } from "./AuthField";
import { Section } from "./AuthUserSheet";
import { useAuthResource } from "./auth-api";

/** What the organization's panel lends its parts. */
interface Part {
  /** The organization's address in the API. */
  path: string;
  canEdit: boolean;
  busy: boolean;
  /** One change at a time; resolves to whether it worked. */
  change: (
    part: string,
    method: "DELETE" | "PATCH" | "POST" | "PUT",
    body: unknown,
    done: string,
  ) => Promise<boolean>;
}

const HOW: Record<AuthOrganizationDomain["mode"], string> = {
  join: "Join when they sign in",
  suggest: "Are offered to join",
};

/** Email domains whose people can join without an invitation. */
export function AuthOrganizationDomains({
  path,
  canEdit,
  busy,
  change,
  roleName,
  roleSelect,
}: Part & {
  roleName: (key: string) => string;
  /** The panel's own way to choose a role. */
  roleSelect: (value: string, onChange: (role: string) => void) => ReactNode;
}) {
  const { data, error, reload } = useAuthResource<{
    data: AuthOrganizationDomain[];
  }>(`${path}/domains`, "Its email domains didn't load");
  const [adding, setAdding] = useState(false);
  const [domain, setDomain] = useState("");
  const [mode, setMode] = useState<AuthOrganizationDomain["mode"]>("suggest");
  const [role, setRole] = useState("member");

  return (
    <Section
      action={
        canEdit ? (
          <Button onClick={() => setAdding(!adding)} size="xs" variant="raised">
            {adding ? "Cancel" : "Add domain"}
          </Button>
        ) : null
      }
      title="Email domains"
    >
      {adding ? (
        <form
          className="mb-5 grid gap-4 rounded-tile border border-hairline p-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const body = { domain, mode, role };
            const done = "Domain added. It needs its DNS record next.";
            if (!(await change("/domains", "POST", body, done))) return;
            setAdding(false);
            setDomain("");
            reload();
          }}
        >
          <AuthField
            id="organization-domain"
            label="Domain"
            maxLength={253}
            mono
            onChange={setDomain}
            placeholder="acme.com"
            required
            value={domain}
          />
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="organization-domain-mode">
              People with an address there
            </Label>
            <ModeSelect
              id="organization-domain-mode"
              onChange={setMode}
              value={mode}
            />
          </div>
          <div className="grid gap-2">
            <Label className="text-xs">Role they get</Label>
            {roleSelect(role, setRole)}
          </div>
          <Button
            className="justify-self-start"
            disabled={busy || !domain.trim()}
            size="sm"
            type="submit"
            variant="hero"
          >
            Add
          </Button>
        </form>
      ) : null}
      {error ? (
        <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
      ) : !data ? (
        <span className="skeleton block h-10 w-full rounded-tile" />
      ) : data.data.length ? (
        <ul className="grid gap-4 text-[13px]">
          {data.data.map((one) => (
            <li className="grid gap-2.5" key={one.id}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{one.domain}</p>
                  <p className="text-[12px] text-muted-foreground">
                    {one.verified_at
                      ? `Verified · ${roleName(one.role)}`
                      : "Waiting for its DNS record"}
                  </p>
                </div>
                {canEdit ? (
                  <>
                    <ModeSelect
                      className="h-8 w-44 text-[12.5px]"
                      disabled={busy}
                      label={`People at ${one.domain}`}
                      onChange={(next) =>
                        void change(
                          `/domains/${one.id}`,
                          "PATCH",
                          { mode: next },
                          `${one.domain} changed`,
                        ).then(reload)
                      }
                      value={one.mode}
                    />
                    <Button
                      aria-label={`Remove ${one.domain}`}
                      data-icon-trigger
                      disabled={busy}
                      onClick={() =>
                        void change(
                          `/domains/${one.id}`,
                          "DELETE",
                          undefined,
                          `${one.domain} was removed. People who joined stay.`,
                        ).then(reload)
                      }
                      size="icon-sm"
                      variant="quiet"
                    >
                      <LiveTrash className="size-3.5" />
                    </Button>
                  </>
                ) : (
                  <span className="text-[12px] text-muted-foreground">
                    {HOW[one.mode]}
                  </span>
                )}
              </div>
              {one.record ? (
                <div className="grid gap-2 rounded-tile border border-hairline p-3 text-[12px]">
                  {[
                    ["Type", one.record.type],
                    ["Name", one.record.name],
                    ["Value", one.record.value],
                  ].map(([label, value]) => (
                    <div className="flex items-center gap-3" key={label}>
                      <span className="w-10 shrink-0 text-muted-foreground">
                        {label}
                      </span>
                      <code className="min-w-0 flex-1 truncate font-geist-mono text-[11.5px]">
                        {value}
                      </code>
                      <CopyButton
                        className="-my-1.5 shrink-0"
                        text={value ?? ""}
                      />
                    </div>
                  ))}
                  {canEdit ? (
                    <Button
                      className="mt-1 justify-self-start"
                      disabled={busy}
                      onClick={() =>
                        void change(
                          `/domains/${one.id}/verify`,
                          "POST",
                          undefined,
                          `${one.domain} is verified`,
                        ).then(reload)
                      }
                      size="xs"
                      variant="raised"
                    >
                      Check the record
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          None yet. With one, its people join without an invitation.
        </p>
      )}
    </Section>
  );
}

function ModeSelect({
  value,
  onChange,
  id,
  label,
  disabled,
  className = "w-full",
}: {
  value: AuthOrganizationDomain["mode"];
  onChange: (mode: AuthOrganizationDomain["mode"]) => void;
  id?: string;
  label?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => onChange(next as AuthOrganizationDomain["mode"])}
      value={value}
    >
      <SelectTrigger
        aria-label={label}
        className={`${DASH_FIELD} ${className}`}
        id={id}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className={DASH_MENU}>
        {(Object.keys(HOW) as AuthOrganizationDomain["mode"][]).map((key) => (
          <SelectItem key={key} value={key}>
            {HOW[key]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Its teams, and which of the people shown are in each. */
export function AuthOrganizationTeams({
  path,
  canEdit,
  busy,
  change,
  members,
  onMembersChanged,
}: Part & {
  /** The page of people the panel is showing. */
  members: AuthOrganizationMember[];
  onMembersChanged: () => void;
}) {
  const { data, error, reload } = useAuthResource<{ data: AuthTeam[] }>(
    `${path}/teams`,
    "Its teams didn't load",
  );
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <Section
      action={
        canEdit ? (
          <Button onClick={() => setAdding(!adding)} size="xs" variant="raised">
            {adding ? "Cancel" : "New team"}
          </Button>
        ) : null
      }
      title="Teams"
    >
      {adding ? (
        <form
          className="mb-4 flex items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const made = await change(
              "/teams",
              "POST",
              { name },
              `${name.trim()} was created`,
            );
            if (!made) return;
            setAdding(false);
            setName("");
            reload();
          }}
        >
          <div className="min-w-0 flex-1">
            <AuthField
              id="team-name"
              label="Name"
              maxLength={64}
              onChange={setName}
              required
              value={name}
            />
          </div>
          <Button
            disabled={busy || !name.trim()}
            size="sm"
            type="submit"
            variant="hero"
          >
            Create
          </Button>
        </form>
      ) : null}
      {error ? (
        <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
      ) : !data ? (
        <span className="skeleton block h-10 w-full rounded-tile" />
      ) : data.data.length ? (
        <ul className="divide-y divide-hairline rounded-tile border border-hairline text-[13px]">
          {data.data.map((team) => {
            const open = openId === team.id;
            return (
              <li className="px-3.5 py-2.5" key={team.id}>
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {team.name}
                      <code className="ml-2 font-geist-mono text-[11.5px] font-normal text-muted-foreground">
                        {team.slug}
                      </code>
                    </p>
                    <p className="text-[12px] text-muted-foreground">
                      {team.members} {team.members === 1 ? "person" : "people"}
                    </p>
                  </div>
                  <Button
                    aria-expanded={open}
                    aria-label={`${open ? "Close" : "Open"} ${team.name}`}
                    onClick={() => setOpenId(open ? null : team.id)}
                    size="xs"
                    variant="raised"
                  >
                    {open ? "Close" : "Open"}
                  </Button>
                </div>
                {open ? (
                  <div className="mt-3 grid gap-2.5 border-t border-hairline pt-3">
                    {members.length ? null : (
                      <p className="text-muted-foreground">
                        Add people to the organization first.
                      </p>
                    )}
                    {members.map((member) => {
                      const who = member.name || member.email || member.user_id;
                      return (
                        <label
                          className="flex cursor-pointer items-center gap-2.5"
                          htmlFor={`team-${team.id}-${member.user_id}`}
                          key={member.user_id}
                        >
                          <Checkbox
                            checked={(member.teams ?? []).includes(team.slug)}
                            disabled={busy || !canEdit}
                            id={`team-${team.id}-${member.user_id}`}
                            onCheckedChange={(on) =>
                              void change(
                                `/teams/${team.id}/members/${member.user_id}`,
                                on === true ? "PUT" : "DELETE",
                                undefined,
                                on === true
                                  ? `${who} is in ${team.name}`
                                  : `${who} left ${team.name}`,
                              ).then(() => {
                                reload();
                                onMembersChanged();
                              })
                            }
                          />
                          <span className="truncate">{who}</span>
                        </label>
                      );
                    })}
                    {canEdit ? (
                      <Button
                        className="mt-1 justify-self-start"
                        disabled={busy}
                        onClick={() =>
                          void change(
                            `/teams/${team.id}`,
                            "DELETE",
                            undefined,
                            `${team.name} was deleted. Its people stay in the organization.`,
                          ).then(() => {
                            reload();
                            onMembersChanged();
                          })
                        }
                        size="xs"
                        variant="danger"
                      >
                        Delete team
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          None yet. Your code sees someone's teams in their token.
        </p>
      )}
    </Section>
  );
}
