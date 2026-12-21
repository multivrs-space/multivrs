"use client";

import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { LiveFingerprint, LiveRefresh } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { PageBody } from "@/features/dashboard/components/PageBody";

/** The Auth service didn't answer, or isn't reachable from here. */
export default function AuthAppError({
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
          description="We couldn't load this app just now. Your users and settings are safe; this is usually temporary."
          glyph={LiveFingerprint}
          title="Auth didn't answer"
        />
      </DashCard>
    </PageBody>
  );
}
