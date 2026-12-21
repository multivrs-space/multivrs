"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog, responseError } from "@/components/ConfirmDialog";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { formatBytes } from "@/components/dashboard/lib/units";
import { Spinner } from "@/components/dashboard/Spinner";
import {
  LiveArchive,
  LiveDownload,
  LiveHistory,
  LiveRefresh,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  DatabaseBackups as Backups,
  DatabaseBackup,
  DatabaseRestore,
} from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { useDatabaseResource } from "./use-database-resource";

const when = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const RESTORE_TONE: Record<DatabaseRestore["status"], string> = {
  running: "text-muted-foreground",
  succeeded: "text-emerald-700 dark:text-emerald-300",
  failed: "text-rose-700 dark:text-rose-300",
};

const RESTORE_LABEL: Record<DatabaseRestore["status"], string> = {
  running: "Restoring",
  succeeded: "Restored",
  failed: "Failed",
};

/** Nightly dumps of this database: download one, or load it into a new database. */
export function DatabaseBackups({
  databaseId,
  databaseName,
  databasesHref,
}: {
  databaseId: string;
  databaseName: string;
  /** The databases list, to open a restored database from. */
  databasesHref: string;
}) {
  const router = useRouter();
  const { data, error, loading, reload } = useDatabaseResource<Backups>(
    `/api/databases/${databaseId}/backups`,
    "Backups didn't load",
  );
  const [restoring, setRestoring] = useState<DatabaseBackup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function download(backup: DatabaseBackup) {
    setBusy(backup.key);
    try {
      const response = await fetch(
        `/api/databases/${databaseId}/backups/download`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: backup.key }),
        },
      );
      if (!response.ok) {
        throw new Error(
          await responseError(response, "The download didn't start"),
        );
      }
      const { url } = (await response.json()) as { url: string };
      window.location.assign(url);
    } catch (failure) {
      toast.error(readableError(failure, "The download didn't start"));
    } finally {
      setBusy(null);
    }
  }

  async function restore(backup: DatabaseBackup) {
    setBusy(backup.key);
    try {
      const response = await fetch(
        `/api/databases/${databaseId}/backups/restore`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: backup.key }),
        },
      );
      if (!response.ok) {
        throw new Error(
          await responseError(response, "The restore didn't start"),
        );
      }
      const started = (await response.json()) as { databaseId: string };
      toast.success("Restoring into a new database");
      setRestoring(null);
      router.push(`${databasesHref}/${started.databaseId}`);
      router.refresh();
    } catch (failure) {
      toast.error(readableError(failure, "The restore didn't start"));
      setBusy(null);
    }
  }

  const refresh = (
    <Button
      aria-label="Refresh backups"
      disabled={loading}
      onClick={() => void reload()}
      size="icon"
      variant="ghost"
    >
      {loading ? <Spinner /> : <LiveRefresh className="size-4" />}
    </Button>
  );

  if (error) {
    return (
      <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
    );
  }
  if (!data) {
    return (
      <div className="grid min-h-48 place-items-center">
        <Spinner />
      </div>
    );
  }
  if (!data.configured) {
    return (
      <DashCard>
        <EmptyState
          description={
            data.plan === "free"
              ? "Free databases aren't backed up. Databases that come with the Multivrs Database add-on are, every night."
              : "Nightly backups aren't running for databases in this environment yet."
          }
          glyph={LiveArchive}
          title={
            data.plan === "free"
              ? "Backups come with the add-on"
              : "No backups here"
          }
        />
      </DashCard>
    );
  }

  return (
    <div className="grid gap-4">
      <DashCard>
        <DashCardHeader
          action={refresh}
          description="Taken every night at 01:00 UTC and kept for a week, then Sunday's for four. Restoring never changes this database."
          icon={LiveArchive}
          title="Nightly backups"
        />
        {data.backups.length === 0 ? (
          <p className="p-5 pt-4 text-[13px] text-muted-foreground">
            The first backup is taken tonight.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 p-5 pt-4">
            {data.backups.map((backup) => (
              <li
                className="flex items-center justify-between gap-3 py-2.5"
                key={backup.key}
              >
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">
                    {when.format(new Date(backup.at))} UTC
                  </p>
                  <p className="text-[12px] text-muted-foreground">
                    {relativeTime(backup.at)} · {formatBytes(backup.sizeBytes)}
                  </p>
                </div>
                {data.canEdit ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      disabled={busy !== null}
                      onClick={() => void download(backup)}
                      size="sm"
                      variant="ghost"
                    >
                      <LiveDownload className="size-3.5" />
                      Download
                    </Button>
                    <Button
                      disabled={busy !== null}
                      onClick={() => setRestoring(backup)}
                      size="sm"
                      variant="outline"
                    >
                      <LiveHistory className="size-3.5" />
                      Restore
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </DashCard>

      {data.restores.length ? (
        <DashCard>
          <DashCardHeader icon={LiveHistory} title="Restores" />
          <ul className="divide-y divide-border/60 p-5 pt-4">
            {data.restores.map((item) => (
              <li
                className="flex items-center justify-between gap-3 py-2.5 text-[13px]"
                key={item.id}
              >
                <div className="min-w-0">
                  <p>
                    {item.backupAt
                      ? `Backup of ${when.format(new Date(item.backupAt))} UTC`
                      : "A backup"}
                    {item.target ? (
                      <>
                        {" into "}
                        <Link
                          className="font-geist-mono hover:underline"
                          href={`${databasesHref}/${item.target.id}`}
                        >
                          {item.target.name}
                        </Link>
                      </>
                    ) : null}
                  </p>
                  <p className="text-[12px] text-muted-foreground">
                    {item.error ?? `Started ${relativeTime(item.createdAt)}`}
                  </p>
                </div>
                <span
                  className={cn(
                    "shrink-0 text-[12px] font-medium",
                    RESTORE_TONE[item.status],
                  )}
                >
                  {RESTORE_LABEL[item.status]}
                </span>
              </li>
            ))}
          </ul>
        </DashCard>
      ) : null}

      <ConfirmDialog
        busy={busy !== null}
        confirmLabel="Restore"
        description={`This makes a new database in the same project and loads the backup into it. ${databaseName} stays as it is, and the new database gets its own connection string.`}
        onConfirm={() => {
          if (restoring) void restore(restoring);
        }}
        onOpenChange={(open) => {
          if (!open) setRestoring(null);
        }}
        open={restoring !== null}
        title="Restore into a new database?"
      />
    </div>
  );
}
