import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";

import { getAdminUsers, USERS_PAGE_SIZE } from "@/app/admin/_actions/queries";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { formatWhole } from "@/components/dashboard/lib/format";
import { TeamAvatar } from "@/components/TeamAvatar";
import { relativeTime } from "@/features/dashboard/lib/relative-time";

const SEARCH_PARAM = "q";
const PAGE_PARAM = "page";

function formatDate(date: Date): string {
  return date.toLocaleDateString("en", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** "Nov 2, 2026, 22:52 UTC": unambiguous wherever the page renders. */
function formatDateTime(date: Date): string {
  return date.toLocaleString("en", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    credential: "password",
    github: "GitHub",
    google: "Google",
  };
  return labels[provider] ?? provider;
}

const PLAN_LABELS: Record<string, string> = {
  enterprise: "Enterprise",
  hobby: "Hobby",
  pro: "Pro",
};

/** Deterministic pastel tone from the email, so fallback avatars vary. */
const AVATAR_TONES = [
  "bg-emerald-800",
  "bg-teal-800",
  "bg-cyan-800",
  "bg-sky-800",
  "bg-indigo-800",
  "bg-violet-800",
  "bg-fuchsia-800",
  "bg-rose-800",
];

function avatarTone(email: string): string {
  let hash = 0;
  for (const char of email) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0;
  }
  const index = Math.abs(hash) % AVATAR_TONES.length;
  return AVATAR_TONES[index] ?? "bg-indigo-800";
}

interface AdminUsersPageProps {
  searchParams: Promise<{ [SEARCH_PARAM]?: string; [PAGE_PARAM]?: string }>;
}

export const instant = false;

export default async function AdminUsersPage({
  searchParams,
}: AdminUsersPageProps) {
  const { [SEARCH_PARAM]: query = "", [PAGE_PARAM]: pageParam } =
    await searchParams;
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);

  const { rows, total } = await getAdminUsers(query, page);
  const pageCount = Math.max(1, Math.ceil(total / USERS_PAGE_SIZE));
  const firstIndex = total === 0 ? 0 : (page - 1) * USERS_PAGE_SIZE + 1;
  const lastIndex = Math.min(page * USERS_PAGE_SIZE, total);

  const buildHref = (nextPage: number) => {
    const params = new URLSearchParams();
    if (query) params.set(SEARCH_PARAM, query);
    params.set(PAGE_PARAM, String(nextPage));
    return `/admin/users?${params.toString()}`;
  };

  return (
    <DashCard>
      <DashCardHeader
        description="Newest first. Last active counts sign-ins, API and CLI use, deploys, SQL runs and sent mail; anything within an hour of sign-up is the sign-up itself."
        title={`Users${total > 0 ? ` (${formatWhole(total)})` : ""}`}
        action={
          <form action="/admin/users" className="flex gap-2">
            <input
              aria-label="Search users"
              className="h-8 w-64 rounded-[9px] border border-hairline bg-transparent px-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-hairline-strong"
              defaultValue={query}
              name={SEARCH_PARAM}
              placeholder="Search email, name or username…"
              type="search"
            />
          </form>
        }
      />

      {rows.length === 0 ? (
        <p className="px-5 pb-5 text-[13px] text-muted-foreground">
          {query ? "No users match that search." : "No users yet."}
        </p>
      ) : (
        <div className="overflow-x-auto px-2 pt-3">
          <table className="w-full min-w-[1080px] text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-hairline text-[11.5px] text-muted-foreground">
                <th className="px-3 py-2 font-medium" scope="col">
                  User
                </th>
                <th className="px-3 py-2 font-medium" scope="col">
                  Last active
                </th>
                <th className="px-3 py-2 font-medium" scope="col">
                  Plan
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Projects
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Deploys
                </th>
                <th className="px-3 py-2 font-medium" scope="col">
                  Sign-in
                </th>
                <th className="px-3 py-2 font-medium" scope="col">
                  Email
                </th>
                <th className="px-3 py-2 text-right font-medium" scope="col">
                  Joined
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((user) => (
                <tr
                  className="border-b border-hairline text-muted-foreground last:border-b-0"
                  key={user.id}
                >
                  <td className="px-3 py-2.5">
                    <div className="flex w-[260px] items-center gap-3">
                      {user.image ? (
                        // A plain eager image: the lazy one never loaded inside
                        // this scrolling table in Firefox-based browsers, and
                        // its alt text filled the circle. The name sits beside
                        // it, so the picture is decorative.
                        // biome-ignore lint/performance/noImgElement: remote avatars, no resizing wanted
                        <img
                          alt=""
                          className="size-8 shrink-0 rounded-full border border-hairline bg-foreground/5 object-cover"
                          decoding="async"
                          height={32}
                          referrerPolicy="no-referrer"
                          src={user.image}
                          width={32}
                        />
                      ) : (
                        <TeamAvatar
                          alt=""
                          className={`${avatarTone(user.email)} text-white`}
                          name={user.name || user.email}
                          size={32}
                        />
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-foreground">
                          {user.name || "—"}
                          {user.username ? (
                            <span className="ml-1.5 font-geist-mono text-[11px] text-muted-foreground/70">
                              @{user.username}
                            </span>
                          ) : null}
                        </p>
                        <p className="truncate text-[12px]">{user.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    {user.lastActiveAt ? (
                      <time
                        className="block text-foreground"
                        dateTime={user.lastActiveAt.toISOString()}
                      >
                        {formatDateTime(user.lastActiveAt)}
                      </time>
                    ) : (
                      <span className="block text-foreground">Never</span>
                    )}
                    <span
                      className={
                        user.returned
                          ? "text-[11.5px]"
                          : "text-[11.5px] text-amber-700 dark:text-amber-300"
                      }
                    >
                      {user.returned
                        ? `${relativeTime(user.lastActiveAt?.toISOString() ?? "")} · ${formatWhole(user.signIns)} sign-in${user.signIns === 1 ? "" : "s"}`
                        : "Not back since sign-up"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    {user.plan ? (
                      <span className="rounded-[6px] bg-foreground/5 px-1.5 py-0.5 font-medium text-foreground">
                        {PLAN_LABELS[user.plan] ?? user.plan}
                      </span>
                    ) : (
                      "Free"
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {formatWhole(user.projects)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {formatWhole(user.deployments)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    {user.providers.length > 0
                      ? user.providers.map(providerLabel).join(", ")
                      : "—"}
                    {user.twoFactorEnabled ? " · 2FA" : ""}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    {user.emailVerified ? "Verified" : "Unverified"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                    {formatDate(user.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 ? (
        <nav
          aria-label="Users pagination"
          className="surface-inset m-2 flex items-center justify-between gap-3 rounded-tile px-3.5 py-2.5 text-[12px] text-muted-foreground"
        >
          <span className="tabular-nums">
            {firstIndex}–{lastIndex} of {formatWhole(total)}
          </span>
          <span aria-hidden="true">
            Page {page} of {pageCount}
          </span>
          <span className="flex items-center gap-1">
            {page > 1 ? (
              <Link
                aria-label="Previous page"
                className="flex size-7 items-center justify-center rounded-[7px] text-foreground transition-colors hover:bg-foreground/5"
                href={buildHref(page - 1)}
              >
                <ChevronLeft aria-hidden="true" className="size-4" />
              </Link>
            ) : (
              <span
                aria-hidden="true"
                className="flex size-7 items-center justify-center text-muted-foreground/40"
              >
                <ChevronLeft className="size-4" />
              </span>
            )}
            {page < pageCount ? (
              <Link
                aria-label="Next page"
                className="flex size-7 items-center justify-center rounded-[7px] text-foreground transition-colors hover:bg-foreground/5"
                href={buildHref(page + 1)}
              >
                <ChevronRight aria-hidden="true" className="size-4" />
              </Link>
            ) : (
              <span
                aria-hidden="true"
                className="flex size-7 items-center justify-center text-muted-foreground/40"
              >
                <ChevronRight className="size-4" />
              </span>
            )}
          </span>
        </nav>
      ) : null}
    </DashCard>
  );
}
