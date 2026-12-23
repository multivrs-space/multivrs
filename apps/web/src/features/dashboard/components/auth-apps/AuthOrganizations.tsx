"use client";

import { useEffect, useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveNetwork } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import {
  SettingsCard,
  SettingsCardBody,
} from "@/features/dashboard/components/settings/SettingsCard";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type {
  AuthAppDetail,
  AuthOrganization,
  AuthOrganizationSettings,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { AuthField } from "./AuthField";
import { AuthOrganizationRules } from "./AuthOrganizationRules";
import { AuthOrganizationSheet } from "./AuthOrganizationSheet";
import { AuthPager } from "./AuthPager";
import { AuthUserAvatar } from "./AuthUserAvatar";
import { authRequest, useAuthResource, useAuthSettings } from "./auth-api";

const OFF: AuthOrganizationSettings = {
  enabled: false,
  people_can_create: true,
  email_domains: false,
  teams: false,
  permissions: [],
  roles: [],
};

/** Teams of an app's users: the list of them, and what each role can do. */
export function AuthOrganizations({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [rules, setRules] = useState(app.settings.organizations ?? OFF);
  const [tab, setTab] = useState<"list" | "rules">("list");

  async function change(
    patch: Partial<AuthOrganizationSettings>,
    done: string,
  ): Promise<boolean> {
    const saved = await save({ organizations: patch }, done);
    if (saved) setRules(saved.organizations ?? OFF);
    return saved !== null;
  }

  if (!rules.enabled) {
    return (
      <SettingsCard id="organizations">
        <SettingsCardBody
          aside={
            app.canEdit ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void change({ enabled: true }, "Organizations are on")
                }
                size="sm"
                variant="hero"
              >
                {busy ? "Turning on…" : "Turn on"}
              </Button>
            ) : null
          }
          description="For apps people use as a team, company or workspace. They create one, invite others and switch between those they're in, all inside your app. Your code reads their role from the token."
          icon={LiveNetwork}
          title="Organizations are off"
        />
      </SettingsCard>
    );
  }

  return (
    <div className="grid gap-4">
      {app.canEdit ? (
        <SegmentedControl
          aria-label="What to see"
          className="justify-self-start"
          onChange={setTab}
          options={[
            { label: "Organizations", value: "list" },
            { label: "Roles and rules", value: "rules" },
          ]}
          value={tab}
        />
      ) : null}
      {tab === "list" ? (
        <OrganizationList app={app} rules={rules} />
      ) : (
        <AuthOrganizationRules busy={busy} onChange={change} rules={rules} />
      )}
    </div>
  );
}

function OrganizationList({
  app,
  rules,
}: {
  app: AuthAppDetail;
  rules: AuthOrganizationSettings;
}) {
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<AuthOrganization | null>(null);
  const [creating, setCreating] = useState(false);

  // Search once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(typed.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const { data, error, loading, reload } = useAuthResource<{
    data: AuthOrganization[];
    total: number;
  }>(
    `/${app.id}/organizations?${new URLSearchParams({ offset: String(offset), query })}`,
    "The list didn't load",
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-52 flex-1">
          <DashboardSearchInput
            clearable
            onValueChange={setTyped}
            placeholder="Search by name, short name or ID"
            value={typed}
          />
        </div>
        {app.canEdit ? (
          <Button onClick={() => setCreating(true)} size="sm" variant="hero">
            Create organization
          </Button>
        ) : null}
      </div>
      {error ? (
        <div className="flex items-center gap-3 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
          <Button onClick={reload} size="xs" variant="raised">
            Try again
          </Button>
        </div>
      ) : !data ? (
        <div className="grid min-h-48 place-items-center">
          <Spinner />
        </div>
      ) : data.data.length ? (
        <DashCard className={cn("transition-opacity", loading && "opacity-60")}>
          <ul className="divide-y divide-hairline">
            {data.data.map((one) => (
              <li key={one.id}>
                <button
                  className="flex w-full min-w-0 items-center gap-3 px-5 py-3 text-left text-[13px] outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]"
                  onClick={() => setOpen(one)}
                  type="button"
                >
                  <AuthUserAvatar user={{ ...one, email: null }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {one.name}
                    </span>
                    <span className="block truncate font-geist-mono text-[11.5px] text-muted-foreground">
                      {one.slug}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] text-muted-foreground">
                    {one.members} {one.members === 1 ? "member" : "members"}
                  </span>
                  <time
                    className="hidden w-32 shrink-0 text-right text-[12px] text-muted-foreground sm:block"
                    dateTime={one.created_at}
                    title={fullTimestamp(one.created_at)}
                  >
                    Made {relativeTime(one.created_at)}
                  </time>
                </button>
              </li>
            ))}
          </ul>
          <AuthPager
            loading={loading}
            offset={offset}
            onMove={setOffset}
            shown={data.data.length}
            total={data.total}
          />
        </DashCard>
      ) : (
        <DashCard>
          <EmptyState
            actions={
              offset > 0 ? (
                <Button onClick={() => setOffset(0)} size="sm" variant="raised">
                  Back to the first page
                </Button>
              ) : undefined
            }
            description={
              query
                ? `Nothing matches “${query}”.`
                : rules.people_can_create
                  ? "Put <OrganizationSwitcher /> in your app, and the ones people create show here."
                  : "Create one here or from your server, then invite people to it."
            }
            glyph={LiveNetwork}
            title={query ? "No matches" : "No organizations yet"}
          />
        </DashCard>
      )}
      {creating ? (
        <CreateOrganizationDialog
          appId={app.id}
          onClose={() => setCreating(false)}
          onCreated={(made) => {
            setCreating(false);
            setOpen(made);
            reload();
          }}
        />
      ) : null}
      {open ? (
        <AuthOrganizationSheet
          app={app}
          key={open.id}
          onChanged={reload}
          onClose={() => setOpen(null)}
          organization={open}
          rules={rules}
        />
      ) : null}
    </>
  );
}

function CreateOrganizationDialog({
  appId,
  onClose,
  onCreated,
}: {
  appId: string;
  onClose: () => void;
  onCreated: (organization: AuthOrganization) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    const fallback = "The organization wasn't made";
    try {
      onCreated(
        await authRequest<AuthOrganization>(
          `/${appId}/organizations`,
          fallback,
          { body: { name: name.trim() }, method: "POST" },
        ),
      );
    } catch (error) {
      setProblem(readableError(error, fallback));
      setBusy(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <form className="grid min-w-0 gap-5" onSubmit={submit}>
          <DashDialogHeader
            description="It starts empty. Invite its first admin once it's made."
            icon={LiveNetwork}
            title="Create an organization"
          />
          <AuthField
            id="organization-name"
            label="Name"
            maxLength={64}
            onChange={(value) => {
              setName(value);
              setProblem(null);
            }}
            placeholder="Acme"
            required
            value={name}
          />
          {problem ? (
            <p className="text-[12px] text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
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
              disabled={busy || !name.trim()}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
