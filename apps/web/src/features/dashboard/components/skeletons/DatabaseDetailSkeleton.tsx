import {
  SkeletonCard,
  SkeletonHeader,
  SkeletonRows,
} from "@/components/dashboard/SkeletonCard";
import { PageBody } from "@/features/dashboard/components/PageBody";

const TABS = ["overview", "tables", "sql", "metrics", "logs", "backups"];

/** Mirrors the database page: back link, header, tabs, then the view. */
export function DatabaseDetailSkeleton() {
  return (
    <PageBody>
      <main aria-busy aria-label="Loading database" className="space-y-5">
        <span className="skeleton block h-4 w-24" />
        <SkeletonHeader action="w-10" />
        <div aria-hidden="true" className="flex gap-2">
          {TABS.map((tab) => (
            <span className="skeleton block h-8 w-20 rounded-tile" key={tab} />
          ))}
        </div>
        <SkeletonCard>
          <span className="skeleton block h-14 w-full rounded-tile" />
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonRows rows={4} />
        </SkeletonCard>
      </main>
    </PageBody>
  );
}
