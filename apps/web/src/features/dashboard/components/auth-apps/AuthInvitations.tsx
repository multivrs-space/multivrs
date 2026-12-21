"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveMailPlus, LiveTrash } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type {
  AuthAppDetail,
  AuthInvitation,
  AuthInvitationPage,
  AuthInvitationStatus,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { AuthPager } from "./AuthPager";
import { authRequest, useAuthResource } from "./auth-api";
import { InvitePeopleDialog, sendInvitations } from "./InvitePeopleDialog";

const EMPTY: Record<AuthInvitationStatus, { title: string; text: string }> = {
  invited: {
    text: "People you invite show here until they create their account.",
    title: "No open invitations",
  },
  joined: {
    text: "People who came in by invitation show here once they have an account.",
    title: "Nobody has joined this way yet",
  },
  waiting: {
    text: "People who ask to join show here, longest waiting first.",
    title: "Nobody is waiting",
  },
};

const WHEN: Record<AuthInvitationStatus, string> = {
  invited: "Invited",
  joined: "Joined",
  waiting: "Asked",
};

/** Who is waiting, who has been let in, and who came. */
export function AuthInvitations({
  app,
  href,
}: {
  app: AuthAppDetail;
  href: string;
}) {
  const waitlistOn = app.settings.restrictions.mode === "waitlist";
  const [status, setStatus] = useState<AuthInvitationStatus>(
    waitlistOn ? "waiting" : "invited",
  );
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<AuthInvitation | null>(null);
  const [busy, setBusy] = useState(false);

  // Search once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(typed.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const { data, error, loading, reload } = useAuthResource<AuthInvitationPage>(
    `/${app.id}/invitations?${new URLSearchParams({ offset: String(offset), query, status })}`,
    "The list didn't load",
  );
  const rows = data?.data ?? [];
  const choosing = app.canEdit && status === "waiting";
  const chosen = rows.filter((row) => picked.has(row.email));

  function show(next: AuthInvitationStatus) {
    setStatus(next);
    setOffset(0);
    setPicked(new Set());
  }

  async function letIn(emails: string[]) {
    setBusy(true);
    const result = await sendInvitations(app.id, emails);
    setBusy(false);
    if (!result) return;
    const [first] = result.skipped;
    if (first) {
      toast.error(
        result.skipped.length === 1
          ? `${first.email}: ${first.reason}`
          : `${result.skipped.length} weren't invited. ${first.email}: ${first.reason}`,
      );
    }
    setPicked(new Set());
    reload();
  }

  async function remove(invitation: AuthInvitation) {
    setBusy(true);
    try {
      await authRequest(
        `/${app.id}/invitations/${invitation.id}`,
        "Nothing was removed",
        { method: "DELETE" },
      );
      toast.success(`${invitation.email} is off the list`);
      setRemoving(null);
      reload();
    } catch (failure) {
      toast.error(readableError(failure, "Nothing was removed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          aria-label="Which people"
          onChange={show}
          options={[
            {
              count: data?.counts.waiting,
              label: "Waitlist",
              value: "waiting",
            },
            { count: data?.counts.invited, label: "Invited", value: "invited" },
            { count: data?.counts.joined, label: "Joined", value: "joined" },
          ]}
          value={status}
        />
        <div className="min-w-52 flex-1">
          <DashboardSearchInput
            clearable
            onValueChange={setTyped}
            placeholder="Search by email"
            value={typed}
          />
        </div>
        {app.canEdit ? (
          <Button onClick={() => setInviting(true)} size="sm" variant="hero">
            Invite people
          </Button>
        ) : null}
      </div>
      {status === "waiting" && !waitlistOn ? (
        <p className="text-[12.5px] text-muted-foreground">
          The waitlist is off, so nobody new can ask to join.
          {app.canEdit ? (
            <>
              {" "}
              <a
                className="text-foreground underline underline-offset-4"
                href={`${href}?view=access`}
              >
                Turn it on
              </a>
            </>
          ) : null}
        </p>
      ) : null}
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
      ) : rows.length ? (
        <DashCard className={cn("transition-opacity", loading && "opacity-60")}>
          {choosing ? (
            <div className="flex h-12 items-center gap-3 border-b border-hairline px-5">
              <Checkbox
                aria-label="Choose everyone on this page"
                checked={
                  chosen.length === rows.length
                    ? true
                    : chosen.length
                      ? "indeterminate"
                      : false
                }
                onCheckedChange={(value) =>
                  setPicked(
                    new Set(
                      value === true ? rows.map(({ email }) => email) : [],
                    ),
                  )
                }
              />
              <p className="flex-1 text-[12.5px] text-muted-foreground">
                {chosen.length ? `${chosen.length} chosen` : "Choose people"}
              </p>
              {chosen.length ? (
                <Button
                  disabled={busy}
                  onClick={() => void letIn(chosen.map(({ email }) => email))}
                  size="xs"
                  variant="hero"
                >
                  {busy ? "Sending…" : `Let in ${chosen.length}`}
                </Button>
              ) : null}
            </div>
          ) : null}
          <ul className="divide-y divide-hairline">
            {rows.map((row) => {
              const when =
                status === "waiting"
                  ? row.requested_at
                  : status === "invited"
                    ? row.invited_at
                    : row.joined_at;
              return (
                <li
                  className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-[13px] transition-colors hover:bg-foreground/[0.03]"
                  key={row.id}
                >
                  {choosing ? (
                    <Checkbox
                      aria-label={`Choose ${row.email}`}
                      checked={picked.has(row.email)}
                      onCheckedChange={(value) =>
                        setPicked((current) => {
                          const next = new Set(current);
                          if (value === true) next.add(row.email);
                          else next.delete(row.email);
                          return next;
                        })
                      }
                    />
                  ) : null}
                  <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                    <p className="truncate font-medium sm:flex-1">
                      {row.email}
                    </p>
                    {status !== "waiting" && row.requested_at ? (
                      <span className="hidden text-[12px] text-muted-foreground md:inline">
                        From the waitlist
                      </span>
                    ) : null}
                    {when ? (
                      <time
                        className="block text-[12px] text-muted-foreground sm:w-36 sm:text-right"
                        dateTime={when}
                        title={fullTimestamp(when)}
                      >
                        {WHEN[status]} {relativeTime(when)}
                      </time>
                    ) : null}
                  </div>
                  {app.canEdit && status !== "joined" ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        disabled={busy}
                        onClick={() => void letIn([row.email])}
                        size="xs"
                        variant="raised"
                      >
                        {status === "waiting" ? "Let in" : "Send again"}
                      </Button>
                      <Button
                        aria-label={`Remove ${row.email}`}
                        data-icon-trigger
                        disabled={busy}
                        onClick={() => setRemoving(row)}
                        size="icon-sm"
                        variant="quiet"
                      >
                        <LiveTrash className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <AuthPager
            loading={loading}
            offset={offset}
            onMove={(next) => {
              setOffset(next);
              setPicked(new Set());
            }}
            shown={rows.length}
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
              query ? `No address contains “${query}”.` : EMPTY[status].text
            }
            glyph={LiveMailPlus}
            title={query ? "No matches" : EMPTY[status].title}
          />
        </DashCard>
      )}
      <InvitePeopleDialog
        appId={app.id}
        onOpenChange={setInviting}
        onSent={() => {
          show("invited");
          reload();
        }}
        open={inviting}
      />
      <ConfirmDialog
        busy={busy}
        confirmLabel="Remove"
        description={
          removing?.status === "waiting"
            ? "They lose their place, and won't be told. They can ask again."
            : "Their link stops working, and they can't sign up unless you invite them again."
        }
        onConfirm={() => {
          if (removing) void remove(removing);
        }}
        onOpenChange={() => setRemoving(null)}
        open={removing !== null}
        title={`Remove ${removing?.email ?? "this person"}?`}
      />
    </div>
  );
}
