"use client";

import { formatBytes } from "@/components/dashboard/lib/units";
import {
  LiveArrowUpRight,
  LiveFileText,
  LiveImage,
  LiveLink,
  LiveLock,
  LiveTrash,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type { StoredFile } from "@/features/dashboard/types/storage.types";

/** One file, and what can be done with it. */
export function FileRow({
  file,
  onCopy,
  onDelete,
  onOpen,
}: {
  file: StoredFile;
  onCopy: () => void;
  onDelete: () => void;
  onOpen: () => void;
}) {
  const Icon = file.contentType.startsWith("image/") ? LiveImage : LiveFileText;
  return (
    <div className="flex min-h-14 items-center gap-3 rounded-tile px-3 py-2 transition-colors hover:bg-foreground/[0.03]">
      <span className="surface-inset grid size-8 shrink-0 place-items-center rounded-[9px] text-muted-foreground">
        <Icon className="size-4" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <p
          className="truncate font-geist-mono text-[13px]"
          title={file.pathname}
        >
          {file.pathname}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 truncate text-[12px] text-muted-foreground">
          {file.visibility === "private" ? (
            <span className="inline-flex items-center gap-1">
              <LiveLock className="size-3" strokeWidth={2} />
              Private ·
            </span>
          ) : null}
          {formatBytes(file.size)} · {relativeTime(file.updatedAt)}
        </p>
      </div>
      <div className="flex shrink-0 items-center">
        <Button
          aria-label={`Open ${file.pathname}`}
          onClick={onOpen}
          size="icon-sm"
          title="Open"
          variant="quiet"
        >
          <LiveArrowUpRight className="size-3.5" />
        </Button>
        <Button
          aria-label={`Copy the link to ${file.pathname}`}
          onClick={onCopy}
          size="icon-sm"
          title="Copy link"
          variant="quiet"
        >
          <LiveLink className="size-3.5" />
        </Button>
        <Button
          aria-label={`Delete ${file.pathname}`}
          onClick={onDelete}
          size="icon-sm"
          title="Delete"
          variant="quiet"
        >
          <LiveTrash className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
