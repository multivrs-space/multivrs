"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import {
  LiveDatabase,
  LiveMoon,
  LiveTriangleAlert,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import {
  DATABASE_IDLE_DAYS,
  type DatabaseDetail,
} from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import { databaseRequest } from "./database-status";

const REFRESH_MS = 4_000;

/** Stands in for a database's pages while it can't be used. */
export function DatabaseAway({ database }: { database: DatabaseDetail }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const { status } = database;
  const working = status === "restoring" || status === "moving";

  // Each look also takes it a step further, so it needn't wait for the hour.
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [working, router]);

  async function resume() {
    setBusy(true);
    try {
      await databaseRequest(
        `${database.id}/resume`,
        "The database didn't start",
      );
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The database didn't start"));
    } finally {
      setBusy(false);
    }
  }

  if (status === "paused") {
    return (
      <DashCard>
        <EmptyState
          actions={
            database.canEdit ? (
              <Button
                disabled={busy}
                onClick={() => void resume()}
                size="sm"
                variant="hero"
              >
                {busy ? "Resuming…" : "Resume database"}
              </Button>
            ) : undefined
          }
          description={`Nothing used it for ${DATABASE_IDLE_DAYS} days, so connections are turned away. Your data is safe. Resuming takes seconds, or a few minutes after a long pause, and the connection string stays the same.`}
          glyph={LiveMoon}
          title={`${database.name} is paused`}
        />
      </DashCard>
    );
  }
  if (status === "error") {
    return (
      <DashCard>
        <EmptyState
          description="Its data couldn't be loaded. Delete this one in Settings and try again; the database it came from wasn't touched."
          glyph={LiveTriangleAlert}
          title="This database didn't finish loading"
        />
      </DashCard>
    );
  }
  return (
    <DashCard>
      <EmptyState
        description={
          status === "moving"
            ? "Its data is on the way to your paid database storage. It can't be used until it arrives. Keep this page open and it takes a few minutes; if you leave, it can take up to two hours."
            : "Its data is being loaded, usually within a few minutes. This page updates by itself, and you can leave it."
        }
        glyph={LiveDatabase}
        title={
          status === "moving"
            ? `Moving ${database.name}`
            : `${database.name} is getting ready`
        }
      />
    </DashCard>
  );
}
