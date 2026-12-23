import Link from "next/link";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { formatBytes } from "@/components/dashboard/lib/units";
import { LiveChevronRight, LiveDatabase } from "@/components/icons/animated";
import { buttonVariants } from "@/components/ui/button-variants";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { ProjectFavicon } from "@/features/dashboard/components/ProjectFavicon";
import { DATABASE_AREA_NAME } from "@/features/dashboard/constants/database-area";
import type { DashboardDatabase } from "@/features/dashboard/types/database.types";
import type {
  DatabaseArea,
  DatabaseAreaProject,
} from "@/features/dashboard/types/database-area.types";

export function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

/** What a project has, in a few words; empty when it has nothing yet. */
function summary(project: DatabaseAreaProject): string {
  const { databases, files } = project;
  return [
    databases.length ? plural(databases.length, "database", "databases") : "",
    files.count
      ? `${plural(files.count, "file", "files")}, ${formatBytes(files.bytes)}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Every project's data in one place: open one to see its four parts. */
export function DatabaseAreaPage({
  area,
  teamSlug,
}: {
  area: DatabaseArea;
  teamSlug: string;
}) {
  const { loose, projects } = area;
  // The ones with something in them first; each half stays in name order.
  const used = projects.filter((project) => summary(project));
  const unused = projects.filter((project) => !summary(project));
  return (
    <PageBody>
      <DashboardPageHeader
        description="Databases, Storage and Realtime for your apps. Each project has its own; open one to see what's in it."
        eyebrow={`${teamSlug} · All projects`}
        title={DATABASE_AREA_NAME}
      />
      {projects.length ? (
        <DashCard>
          <ul className="divide-y divide-hairline p-1.5">
            {[...used, ...unused].map((project) => (
              <li
                className="group relative flex min-h-16 items-center gap-3 rounded-tile px-3 py-2.5 transition-colors hover:bg-foreground/[0.03] sm:gap-4"
                data-icon-trigger
                key={project.id}
              >
                <ProjectFavicon
                  className="size-9"
                  name={project.name}
                  url={project.faviconUrl}
                />
                <div className="min-w-0 flex-1">
                  <Link
                    className="block truncate text-[14px] font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-tile focus-visible:after:ring-2 focus-visible:after:ring-ring"
                    href={`/${teamSlug}/${project.slug}/database`}
                  >
                    {project.name}
                  </Link>
                  <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                    {summary(project) || "Nothing here yet"}
                  </p>
                </div>
                <LiveChevronRight
                  className="size-4 shrink-0 text-muted-foreground/60"
                  strokeWidth={2}
                />
              </li>
            ))}
          </ul>
        </DashCard>
      ) : (
        <DashCard>
          <EmptyState
            actions={
              <Link
                className={buttonVariants({ size: "sm", variant: "hero" })}
                href={`/${teamSlug}/new`}
              >
                New project
              </Link>
            }
            description="A project holds an app's databases, files and live messages together."
            glyph={LiveDatabase}
            title="No projects yet"
          />
        </DashCard>
      )}
      <LooseDatabases databases={loose} teamSlug={teamSlug} />
    </PageBody>
  );
}

/** Databases outside any project, with the way to put one in. */
function LooseDatabases({
  databases,
  teamSlug,
}: {
  databases: DashboardDatabase[];
  teamSlug: string;
}) {
  if (!databases.length) return null;
  return (
    <DashCard>
      <DashCardHeader
        description="These belong to your account. Put one in a project to keep it with the rest of that app."
        title="Not in a project"
      />
      <ul className="divide-y divide-hairline p-1.5 pt-3">
        {databases.map(({ id, name, postgresVersion }) => {
          const href = `/${teamSlug}/~/databases/${id}`;
          return (
            <li
              className="flex min-h-14 items-center gap-3 rounded-tile px-3 py-2"
              key={id}
            >
              <span className="surface-inset grid size-9 shrink-0 place-items-center rounded-tile text-muted-foreground">
                <LiveDatabase className="size-4" strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <Link
                  className="block truncate text-[13.5px] font-medium text-foreground hover:underline"
                  href={href}
                >
                  {name}
                </Link>
                <p className="text-[12px] text-muted-foreground">
                  Postgres {postgresVersion}
                </p>
              </div>
              <Link
                aria-label={`Put ${name} in a project`}
                className={buttonVariants({ size: "xs", variant: "raised" })}
                href={`${href}?view=settings`}
              >
                Put in a project
              </Link>
            </li>
          );
        })}
      </ul>
    </DashCard>
  );
}
