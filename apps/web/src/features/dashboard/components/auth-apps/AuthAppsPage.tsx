"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import {
  LiveFingerprint,
  LivePlus,
  LiveRefresh,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { DashboardAuthApp } from "@/features/dashboard/types/auth-app.types";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { CreateAuthAppDialog } from "./CreateAuthAppDialog";

const count = new Intl.NumberFormat("en");

/** Every Auth app in scope, and the way to make a new one. */
export function AuthAppsPage({
  apps,
  projects,
  teamSlug,
  scope,
  configured,
  unavailable = false,
}: {
  apps: DashboardAuthApp[];
  projects: DomainProjectOption[];
  teamSlug: string;
  scope: string;
  /** False where no Auth service is set up, e.g. a fresh environment. */
  configured: boolean;
  /** True when the Auth service is set up but didn't answer. */
  unavailable?: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const appsHref = `/${teamSlug}/${scope}/auth`;
  const needle = query.trim().toLowerCase();
  const visible = apps.filter((app) =>
    [app.name, app.slug, app.project?.name ?? ""].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
  const canCreate =
    configured && !unavailable && (scope === "~" || projects.length > 0);
  const createButton = (
    <Button
      data-icon-trigger
      onClick={() => setCreateOpen(true)}
      size="sm"
      variant="hero"
    >
      <LivePlus strokeWidth={2} />
      Create app
    </Button>
  );

  return (
    <PageBody>
      <DashboardPageHeader
        actions={canCreate ? createButton : undefined}
        description="Sign-in, users and sessions for the apps you build. Each Auth app has its own users and address, with a Production and a Development side."
        eyebrow={scope === "~" ? `${teamSlug} · All projects` : scope}
        title="Auth"
      />
      {!configured ? (
        <DashCard>
          <EmptyState
            description="Add sign-up, sign-in and user accounts to your apps without building them yourself. We're putting the finishing touches on it."
            glyph={LiveFingerprint}
            title="Auth is coming soon"
          />
        </DashCard>
      ) : unavailable ? (
        <DashCard>
          <EmptyState
            actions={
              <Button
                data-icon-trigger
                onClick={() => router.refresh()}
                size="sm"
                variant="hero"
              >
                <LiveRefresh strokeWidth={2} />
                Try again
              </Button>
            }
            description="We couldn't load your Auth apps just now. Your users and settings are safe; this is usually temporary."
            glyph={LiveFingerprint}
            title="Auth didn't answer"
          />
        </DashCard>
      ) : apps.length ? (
        <>
          {apps.length > 5 ? (
            <DashboardSearchInput
              clearable
              onValueChange={setQuery}
              placeholder="Search apps"
              value={query}
            />
          ) : null}
          <DashCard>
            <div className="divide-y divide-hairline p-1.5">
              {visible.map((app) => (
                <AppRow
                  app={app}
                  href={`${appsHref}/${app.id}`}
                  key={app.id}
                  showProject={scope === "~"}
                />
              ))}
              {visible.length ? null : (
                <p className="py-14 text-center text-[13px] text-muted-foreground">
                  No apps match “{query}”.
                </p>
              )}
            </div>
          </DashCard>
        </>
      ) : (
        <DashCard>
          <EmptyState
            actions={canCreate ? createButton : undefined}
            description="Create an app, connect it to your code with a few variables, and put the sign-in form on a page of your own site."
            glyph={LiveFingerprint}
            title="No Auth apps yet"
          />
        </DashCard>
      )}
      {canCreate ? (
        <CreateAuthAppDialog
          account={teamSlug}
          allowNoProject={scope === "~"}
          appsHref={appsHref}
          onOpenChange={setCreateOpen}
          open={createOpen}
          projects={projects}
        />
      ) : null}
    </PageBody>
  );
}

function AppRow({
  app,
  href,
  showProject,
}: {
  app: DashboardAuthApp;
  href: string;
  showProject: boolean;
}) {
  return (
    <div className="group relative flex min-h-16 items-center gap-3 rounded-tile px-3 py-2.5 transition-colors hover:bg-foreground/[0.03] sm:gap-4">
      <span className="surface-inset grid size-9 shrink-0 place-items-center rounded-tile text-muted-foreground">
        <LiveFingerprint className="size-4" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <Link
          className="block truncate text-[14px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-tile focus-visible:after:ring-2 focus-visible:after:ring-ring"
          href={href}
        >
          {app.name}
        </Link>
        <p className="mt-0.5 truncate font-geist-mono text-[11.5px] text-muted-foreground">
          {app.id}
        </p>
      </div>
      {showProject && app.project ? (
        <span className="hidden shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary md:inline-flex">
          {app.project.name}
        </span>
      ) : null}
      <div className="shrink-0 text-right">
        <p className="figure text-[13px] font-medium">
          {count.format(app.users)} {app.users === 1 ? "user" : "users"}
        </p>
        <p className="mt-0.5 text-[11.5px] text-muted-foreground">
          {app.development?.users
            ? `${count.format(app.development.users)} in development`
            : `created ${relativeTime(app.createdAt)}`}
        </p>
      </div>
    </div>
  );
}
