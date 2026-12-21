import {
  SkeletonCard,
  SkeletonHeader,
  SkeletonRows,
} from "@/components/dashboard/SkeletonCard";
import { PageBody } from "@/features/dashboard/components/PageBody";

export default function Loading() {
  return (
    <PageBody>
      <main aria-busy aria-label="Loading Auth app" className="space-y-5">
        <SkeletonHeader action="w-28" />
        <SkeletonCard>
          <span className="skeleton block h-14 w-full rounded-tile" />
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonRows rows={5} />
        </SkeletonCard>
      </main>
    </PageBody>
  );
}
