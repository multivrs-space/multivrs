"use client";

import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { LiveDatabase, LiveRefresh } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { PageBody } from "@/features/dashboard/components/PageBody";

/** The database's server didn't answer, or isn't reachable from here. */
export default function DatabaseError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <PageBody>
      <DashCard>
        <EmptyState
          actions={
            <Button data-icon-trigger onClick={reset} size="sm" variant="hero">
              <LiveRefresh strokeWidth={2} />
              Try again
            </Button>
          }
          description="We couldn't reach the server this database lives on. Your data is safe; this is usually temporary."
          glyph={LiveDatabase}
          title="This database is unavailable right now"
        />
      </DashCard>
    </PageBody>
  );
}
