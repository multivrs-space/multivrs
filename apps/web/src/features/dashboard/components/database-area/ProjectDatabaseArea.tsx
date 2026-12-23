import Link from "next/link";
import type { ReactNode } from "react";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { formatBytes } from "@/components/dashboard/lib/units";
import {
  type AnimatedIcon,
  LiveCloud,
  LiveDatabase,
  LiveZap,
} from "@/components/icons/animated";
import { buttonVariants } from "@/components/ui/button-variants";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { databaseAreaEyebrow } from "@/features/dashboard/constants/database-area";
import type { DatabaseAreaProject } from "@/features/dashboard/types/database-area.types";
import { plural } from "./DatabaseAreaPage";

const MOST_SHOWN = 4;

/** One project's databases, files and live messages together. */
export function ProjectDatabaseArea({
  project,
  teamSlug,
}: {
  project: DatabaseAreaProject;
  teamSlug: string;
}) {
  const base = `/${teamSlug}/${project.slug}`;
  const { databases, files } = project;
  return (
    <PageBody>
      <DashboardPageHeader
        actions={
          <Link
            className={buttonVariants({ size: "sm", variant: "raised" })}
            href={`/${teamSlug}/~/database`}
          >
            All projects
          </Link>
        }
        description="Everything this project keeps: its data, its files and its live messages."
        eyebrow={databaseAreaEyebrow(project.slug)}
        title={project.name}
      />
      <div className="grid gap-3 lg:grid-cols-2 lg:[&>*:first-child]:col-span-2">
        <Part
          about="Postgres, with tables, SQL and an API"
          empty="No databases yet."
          href={`${base}/databases`}
          icon={LiveDatabase}
          items={databases.map(({ id, name, postgresVersion, status }) => ({
            href: `${base}/databases/${id}`,
            id,
            name,
            note:
              status === "ready"
                ? `Postgres ${postgresVersion}`
                : status === "error"
                  ? "Needs a look"
                  : status.charAt(0).toUpperCase() + status.slice(1),
          }))}
          title="Databases"
        />
        <Part
          about="Files your app and its users upload"
          empty="No files yet."
          href={`${base}/storage`}
          icon={LiveCloud}
          title="Storage"
        >
          {files.count ? (
            <p className="text-[13px] text-muted-foreground">
              <span className="figure mr-1.5 text-[22px] font-semibold tracking-[-0.02em] text-foreground">
                {formatBytes(files.bytes)}
              </span>
              in {plural(files.count, "file", "files")}
            </p>
          ) : null}
        </Part>
        <Part
          about="Live messages, and who's here"
          empty={
            project.realtimePaused
              ? "Paused: this month's messages ran out."
              : "Ready to use. Open it to try a channel."
          }
          href={`${base}/realtime`}
          icon={LiveZap}
          title="Realtime"
        />
      </div>
    </PageBody>
  );
}

interface PartItem {
  id: string;
  name: string;
  note: string;
  href: string;
}

function Part({
  about,
  children,
  empty,
  href,
  icon,
  items = [],
  title,
}: {
  about: string;
  children?: ReactNode;
  /** Said when there's nothing to show. */
  empty: string;
  href: string;
  icon: AnimatedIcon;
  items?: PartItem[];
  title: string;
}) {
  return (
    <DashCard className="lg:min-h-44">
      <DashCardHeader
        action={
          <Link
            aria-label={`Open ${title}`}
            className={buttonVariants({ size: "xs", variant: "raised" })}
            href={href}
          >
            Open
          </Link>
        }
        description={about}
        icon={icon}
        title={title}
      />
      {items.length ? (
        <ul className="mt-3 divide-y divide-hairline px-2 pb-2">
          {items.slice(0, MOST_SHOWN).map((item) => (
            <li key={item.id}>
              <Link
                className="flex items-center justify-between gap-3 rounded-control px-3 py-2.5 text-[13px] outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-ring"
                href={item.href}
              >
                <span className="truncate font-medium text-foreground">
                  {item.name}
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground">
                  {item.note}
                </span>
              </Link>
            </li>
          ))}
          {items.length > MOST_SHOWN ? (
            <li className="px-3 py-2.5 text-[12px] text-muted-foreground">
              and {items.length - MOST_SHOWN} more
            </li>
          ) : null}
        </ul>
      ) : (
        <div className="mt-auto p-5">
          {children || (
            <p className="text-[13px] text-muted-foreground">{empty}</p>
          )}
        </div>
      )}
    </DashCard>
  );
}
