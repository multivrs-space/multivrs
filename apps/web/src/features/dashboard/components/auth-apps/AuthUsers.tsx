"use client";

import { ArrowDown } from "lucide-react";
import { useEffect, useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveUsersRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import { SettingsBadge } from "@/features/dashboard/components/settings/SettingsCard";
import {
  fullTimestamp,
  relativeTime,
} from "@/features/dashboard/lib/relative-time";
import type {
  AuthAppDetail,
  AuthUser,
  AuthUserSort,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";
import { AuthPager } from "./AuthPager";
import { AuthUserAvatar } from "./AuthUserAvatar";
import { AuthUserSheet } from "./AuthUserSheet";
import { useAuthResource } from "./auth-api";
import { ImportUsersDialog } from "./ImportUsersDialog";
import { InvitePeopleDialog } from "./InvitePeopleDialog";

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

/** Find someone, and open them to see or change their account. */
export function AuthUsers({ app }: { app: AuthAppDetail }) {
  const { id: appId, canEdit } = app;
  const usernames = app.settings.methods.username;
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<Sort>({ by: "joined", order: "desc" });
  const [openId, setOpenId] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [importing, setImporting] = useState(false);

  // Search once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(typed.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const { data, error, loading, reload } = useAuthResource<{
    data: AuthUser[];
    total: number;
  }>(
    `/${appId}/users?${new URLSearchParams({ offset: String(offset), order: sort.order, query, sort: sort.by })}`,
    "The users didn't load",
  );
  const users = data?.data ?? [];
  const total = data?.total ?? 0;

  function sortBy(by: AuthUserSort) {
    setSort((now) => ({
      by,
      order: now.by === by && now.order === "desc" ? "asc" : "desc",
    }));
    setOffset(0);
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <DashboardSearchInput
            clearable
            onValueChange={setTyped}
            placeholder="Search by email, name, username or ID"
            value={typed}
          />
        </div>
        {canEdit ? (
          <>
            <Button
              onClick={() => setImporting(true)}
              size="sm"
              variant="raised"
            >
              Import
            </Button>
            <Button onClick={() => setInviting(true)} size="sm" variant="hero">
              Invite people
            </Button>
          </>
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
      ) : users.length ? (
        <DashCard className={cn("transition-opacity", loading && "opacity-60")}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-hairline text-[11.5px] text-muted-foreground">
                <tr>
                  <th className="px-5 py-2.5 font-medium">User</th>
                  {usernames ? (
                    <th className="hidden px-3 py-2.5 font-medium lg:table-cell">
                      Username
                    </th>
                  ) : null}
                  <th className="hidden px-3 py-2.5 font-medium sm:table-cell">
                    Status
                  </th>
                  <SortHeader
                    by="signed_in"
                    className="hidden px-3 md:table-cell"
                    label="Last signed in"
                    onSort={sortBy}
                    sort={sort}
                  />
                  <SortHeader
                    by="joined"
                    className="px-5 text-right sm:px-3 sm:text-left"
                    label="Joined"
                    onSort={sortBy}
                    sort={sort}
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {users.map((user) => (
                  <UserRow
                    key={user.id}
                    onOpen={() => setOpenId(user.id)}
                    user={user}
                    usernames={usernames}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <AuthPager
            loading={loading}
            offset={offset}
            onMove={setOffset}
            shown={users.length}
            total={total}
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
                ? `Nobody's email, name, username or ID contains “${query}”.`
                : "People show here as soon as they sign up in your app. Make the first account yourself to try it."
            }
            glyph={LiveUsersRound}
            title={query ? "No matches" : "No users yet"}
          />
        </DashCard>
      )}
      <InvitePeopleDialog
        app={app}
        onOpenChange={setInviting}
        onSent={() => {}}
        open={inviting}
      />
      {importing ? (
        <ImportUsersDialog
          appId={appId}
          onClose={() => setImporting(false)}
          onImported={reload}
        />
      ) : null}
      {openId ? (
        <AuthUserSheet
          appId={appId}
          canEdit={canEdit}
          key={openId}
          onChanged={reload}
          onClose={() => setOpenId(null)}
          userId={openId}
        />
      ) : null}
    </div>
  );
}

interface Sort {
  by: AuthUserSort;
  order: "asc" | "desc";
}

/** A column people can order the list by; pressing it again reverses it. */
function SortHeader({
  by,
  label,
  sort,
  onSort,
  className,
}: {
  by: AuthUserSort;
  label: string;
  sort: Sort;
  onSort: (by: AuthUserSort) => void;
  className?: string;
}) {
  const on = sort.by === by;
  return (
    <th
      aria-sort={
        on ? (sort.order === "asc" ? "ascending" : "descending") : "none"
      }
      className={cn("py-1 font-medium", className)}
    >
      <button
        className={cn(
          "-mx-1.5 inline-flex h-7 items-center gap-1 rounded-control px-1.5 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          on && "text-foreground",
        )}
        onClick={() => onSort(by)}
        type="button"
      >
        {label}
        <ArrowDown
          aria-hidden="true"
          className={cn(
            "size-3 transition-transform",
            on ? "opacity-100" : "opacity-0",
            sort.order === "asc" && "rotate-180",
          )}
        />
      </button>
    </th>
  );
}

function UserRow({
  user,
  usernames,
  onOpen,
}: {
  user: AuthUser;
  usernames: boolean;
  onOpen: () => void;
}) {
  return (
    <tr className="relative transition-colors hover:bg-foreground/[0.03]">
      <td className="w-full max-w-0 px-5 py-2.5 sm:w-2/5">
        <div className="flex min-w-0 items-center gap-3">
          <AuthUserAvatar user={user} />
          <div className="min-w-0">
            <button
              className="block max-w-full truncate text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              onClick={onOpen}
              type="button"
            >
              {user.name || user.email || user.id}
            </button>
            {user.name && user.email ? (
              <p className="truncate text-[12px] text-muted-foreground">
                {user.email}
              </p>
            ) : null}
          </div>
        </div>
      </td>
      {usernames ? (
        <td className="hidden px-3 py-2.5 text-muted-foreground lg:table-cell">
          {user.username ?? "—"}
        </td>
      ) : null}
      <td className="hidden px-3 py-2.5 sm:table-cell">
        <AuthUserStatus user={user} />
      </td>
      <td className="hidden px-3 py-2.5 whitespace-nowrap text-muted-foreground md:table-cell">
        {user.last_sign_in_at ? <When at={user.last_sign_in_at} /> : "Never"}
      </td>
      <td className="px-5 py-2.5 text-right whitespace-nowrap text-muted-foreground sm:px-3 sm:text-left">
        <When at={user.created_at} />
      </td>
    </tr>
  );
}

/** The date, with the exact time on hover. */
function When({ at }: { at: string }) {
  return (
    <time
      className="relative z-[1]"
      dateTime={at}
      title={`${relativeTime(at)}, ${fullTimestamp(at)}`}
    >
      {date.format(new Date(at))}
    </time>
  );
}

export function AuthUserStatus({ user }: { user: AuthUser }) {
  if (user.banned) {
    return (
      <span className="rounded-full bg-rose-500/10 px-2 py-0.5 text-[11.5px] font-medium text-rose-700 dark:text-rose-300">
        Banned
      </span>
    );
  }
  return user.email_verified ? (
    <span className="text-[12.5px] text-muted-foreground">Verified</span>
  ) : (
    <SettingsBadge>Unverified</SettingsBadge>
  );
}
