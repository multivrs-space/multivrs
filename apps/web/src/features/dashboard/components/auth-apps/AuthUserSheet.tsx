"use client";

import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type { AuthUserDetail } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { ActAsUserDialog } from "./ActAsUserDialog";
import { AuthUserAvatar } from "./AuthUserAvatar";
import { AuthUserStatus } from "./AuthUsers";
import { authRequest, useAuthResource } from "./auth-api";
import { authMethodLabel, deviceLabel } from "./auth-log-labels";

type Action = "ban" | "delete" | "two-factor";

/** One person: how they sign in, where they're signed in, and what you can do. */
export function AuthUserSheet({
  appId,
  userId,
  canEdit,
  onClose,
  onChanged,
}: {
  appId: string;
  userId: string;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const path = `/${appId}/users/${userId}`;
  const { data, error, reload } = useAuthResource<AuthUserDetail>(
    path,
    "This person didn't load",
  );
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [acting, setActing] = useState(false);
  const [busy, setBusy] = useState(false);
  const user = data?.user;
  const label = user ? user.name || user.email || user.id : "User";

  async function run(
    work: () => Promise<unknown>,
    done: string,
    fallback: string,
    after: () => void = reload,
  ) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
      setConfirm(null);
      onChanged();
      after();
    } catch (failure) {
      toast.error(readableError(failure, fallback));
    } finally {
      setBusy(false);
    }
  }

  const setBanned = (banned: boolean) =>
    run(
      () =>
        authRequest(`${path}/banned`, "Nothing was changed", {
          body: { banned },
          method: "PUT",
        }),
      banned
        ? `${label} is banned and signed out`
        : `${label} can sign in again`,
      "Nothing was changed",
    );

  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <SheetContent className="dashboard-surface w-full gap-0 overflow-y-auto border-hairline bg-ink font-hanken text-foreground sm:max-w-md">
        <header className="flex items-center gap-3 border-b border-hairline p-5 pr-14">
          {user ? <AuthUserAvatar user={user} /> : null}
          <div className="min-w-0">
            <SheetTitle className="truncate text-[15.5px] font-semibold tracking-[-0.015em]">
              {label}
            </SheetTitle>
            <SheetDescription className="truncate text-[12.5px]">
              {!user
                ? "Loading their account"
                : user.name
                  ? (user.email ?? "No email address")
                  : "No name given"}
            </SheetDescription>
          </div>
        </header>
        {error ? (
          <p className="p-5 text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data || !user ? (
          <div className="grid gap-3 p-5">
            <span className="skeleton block h-20 w-full rounded-tile" />
            <span className="skeleton block h-28 w-full rounded-tile" />
          </div>
        ) : (
          <>
            <Section title="Account">
              <dl className="grid gap-2.5 text-[13px]">
                <Fact label="Status">
                  <AuthUserStatus user={user} />
                </Fact>
                <Fact label="Joined">{fullTimestamp(user.created_at)}</Fact>
                <Fact label="Last active">
                  {user.last_active_at
                    ? relativeTime(user.last_active_at)
                    : "Never"}
                </Fact>
                {user.username ? (
                  <Fact label="Username">{user.username}</Fact>
                ) : null}
                <Fact label="Two-factor">
                  {data.two_factor
                    ? `On, ${data.two_factor.codes_left} of 10 backup codes left`
                    : "Off"}
                </Fact>
                <Fact label="ID">
                  <code className="truncate font-geist-mono text-[11.5px]">
                    {user.id}
                  </code>
                  <CopyButton className="-my-1 shrink-0" text={user.id} />
                </Fact>
                {user.external_id ? (
                  <Fact label="Your ID for them">
                    <code className="truncate font-geist-mono text-[11.5px]">
                      {user.external_id}
                    </code>
                    <CopyButton
                      className="-my-1 shrink-0"
                      text={user.external_id}
                    />
                  </Fact>
                ) : null}
              </dl>
            </Section>
            <Section title="Signs in with">
              <ul className="grid gap-2.5 text-[13px]">
                {data.identities.map((identity) => (
                  <li
                    className="flex items-baseline justify-between gap-3"
                    key={identity.id}
                  >
                    <span className="min-w-0 truncate">
                      {authMethodLabel(identity.kind)}
                      {identity.email && identity.email !== user.email ? (
                        <span className="text-muted-foreground">
                          {" "}
                          · {identity.email}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">
                      {identity.last_used_at
                        ? `used ${relativeTime(identity.last_used_at)}`
                        : "not used yet"}
                    </span>
                  </li>
                ))}
                {data.passkeys.map((passkey) => (
                  <li
                    className="flex items-baseline justify-between gap-3"
                    key={passkey.id}
                  >
                    <span className="min-w-0 truncate">
                      Passkey
                      <span className="text-muted-foreground">
                        {" "}
                        · {passkey.name}
                      </span>
                    </span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">
                      {passkey.last_used_at
                        ? `used ${relativeTime(passkey.last_used_at)}`
                        : "not used yet"}
                    </span>
                  </li>
                ))}
                {data.identities.length || data.passkeys.length ? null : (
                  <li className="text-muted-foreground">Their email only</li>
                )}
              </ul>
            </Section>
            <Section
              action={
                canEdit && data.sessions.length ? (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () =>
                          authRequest(
                            `${path}/sign-out`,
                            "They weren't signed out",
                            { method: "POST" },
                          ),
                        `${label} is signed out everywhere`,
                        "They weren't signed out",
                      )
                    }
                    size="xs"
                    variant="raised"
                  >
                    Sign out everywhere
                  </Button>
                ) : null
              }
              title="Signed in on"
            >
              <ul className="grid gap-2.5 text-[13px]">
                {data.sessions.map((session) => (
                  <li
                    className="flex items-baseline justify-between gap-3"
                    key={session.id}
                  >
                    <span className="min-w-0 truncate">
                      {deviceLabel(session.user_agent)}
                      {session.ip ? (
                        <span className="text-muted-foreground">
                          {" "}
                          · {session.ip}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">
                      {relativeTime(session.last_active_at)}
                    </span>
                  </li>
                ))}
                {data.sessions.length ? null : (
                  <li className="text-muted-foreground">
                    Not signed in anywhere
                  </li>
                )}
              </ul>
            </Section>
            <Metadata title="Public metadata" value={user.public_metadata} />
            <Metadata title="Private metadata" value={user.private_metadata} />
            <Metadata title="Unsafe metadata" value={user.unsafe_metadata} />
            {canEdit ? (
              <div className="mt-auto flex flex-wrap gap-2 border-t border-hairline p-5">
                {user.banned ? null : (
                  <Button
                    disabled={busy}
                    onClick={() => setActing(true)}
                    size="sm"
                    variant="raised"
                  >
                    Sign in as them
                  </Button>
                )}
                {user.banned ? (
                  <Button
                    disabled={busy}
                    onClick={() => void setBanned(false)}
                    size="sm"
                    variant="raised"
                  >
                    Lift ban
                  </Button>
                ) : (
                  <Button
                    disabled={busy}
                    onClick={() => setConfirm("ban")}
                    size="sm"
                    variant="raised"
                  >
                    Ban
                  </Button>
                )}
                {data.two_factor ? (
                  <Button
                    disabled={busy}
                    onClick={() => setConfirm("two-factor")}
                    size="sm"
                    variant="raised"
                  >
                    Reset two-factor
                  </Button>
                ) : null}
                <Button
                  disabled={busy}
                  onClick={() => setConfirm("delete")}
                  size="sm"
                  variant="danger"
                >
                  Delete user
                </Button>
              </div>
            ) : null}
          </>
        )}
        {acting ? (
          <ActAsUserDialog
            name={label}
            onClose={() => setActing(false)}
            path={path}
          />
        ) : null}
        <ConfirmDialog
          busy={busy}
          confirmLabel="Ban"
          description="They're signed out everywhere and can't sign in again until you lift the ban. Their account and data stay."
          onConfirm={() => void setBanned(true)}
          onOpenChange={() => setConfirm(null)}
          open={confirm === "ban"}
          title={`Ban ${label}?`}
        />
        <ConfirmDialog
          busy={busy}
          confirmLabel="Reset two-factor"
          description="For someone who lost their phone and their backup codes. Check it's really them first: until they set it up again, their first step alone signs them in."
          onConfirm={() =>
            void run(
              () =>
                authRequest(`${path}/two-factor`, "Two-factor wasn't reset", {
                  method: "DELETE",
                }),
              `Two-factor is off for ${label}`,
              "Two-factor wasn't reset",
            )
          }
          onOpenChange={() => setConfirm(null)}
          open={confirm === "two-factor"}
          title={`Reset two-factor for ${label}?`}
        />
        <ConfirmDialog
          busy={busy}
          confirmLabel="Delete user"
          description="Their account, sign-in methods and sessions are removed for good. They can sign up again with the same address; to stop that, ban them instead."
          onConfirm={() =>
            void run(
              () =>
                authRequest(path, "The user wasn't deleted", {
                  method: "DELETE",
                }),
              `${label} was deleted`,
              "The user wasn't deleted",
              onClose,
            )
          }
          onOpenChange={() => setConfirm(null)}
          open={confirm === "delete"}
          title={`Delete ${label}?`}
        />
      </SheetContent>
    </Sheet>
  );
}

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-b border-hairline p-5 last:border-b-0">
      <div className="mb-3 flex min-h-7 items-center justify-between gap-3">
        <h3 className="text-[12px] font-medium text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Fact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-6">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1">{children}</dd>
    </div>
  );
}

/** Shown only when the app stored something. */
function Metadata({
  title,
  value,
}: {
  title: string;
  value: Record<string, unknown> | null;
}) {
  if (!value || Object.keys(value).length === 0) return null;
  return (
    <Section title={title}>
      <pre className="overflow-x-auto rounded-tile border border-hairline bg-foreground/[0.02] p-3 font-geist-mono text-[11.5px] leading-relaxed">
        {JSON.stringify(value, null, 2)}
      </pre>
    </Section>
  );
}
