"use client";

import { useDeferredValue, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveCloud, LiveFileUp } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { DashboardSearchInput } from "@/features/dashboard/components/DashboardSearchInput";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type {
  StoredFile,
  StoredFilePage,
} from "@/features/dashboard/types/storage.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { FileRow } from "./FileRow";
import { useUploads } from "./use-uploads";

type Visibility = "public" | "private";

/** A project's files: drop some in, open, link and delete. */
export function FileBrowser({
  onChange,
  projectId,
}: {
  /** What's stored changed, so any totals are out of date. */
  onChange: () => void;
  projectId: string;
}) {
  const path = `/api/projects/${projectId}/files`;
  const [query, setQuery] = useState("");
  const prefix = useDeferredValue(query.trim());
  const listPath = `${path}?${new URLSearchParams({ prefix })}`;
  const { data, error, loading, reload } = useApiResource<StoredFilePage>(
    listPath,
    "The files didn't load",
  );
  const [more, setMore] = useState<StoredFilePage | null>(null);
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [over, setOver] = useState(false);
  const [deleting, setDeleting] = useState<StoredFile | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => {
    setMore(null);
    reload();
    onChange();
  };
  const { sending, upload } = useUploads(projectId, refresh);
  const files = [...(data?.files ?? []), ...(more?.files ?? [])];
  const cursor = (more ?? data)?.cursor;

  async function act<T>(task: () => Promise<T>, fallback: string) {
    try {
      return await task();
    } catch (failure) {
      toast.error(readableError(failure, fallback));
      return null;
    }
  }

  const urlOf = (file: StoredFile) =>
    act(
      () =>
        apiRequest<{ url: string; expiresAt: string | null }>(
          `${path}/url`,
          "The link wasn't made",
          { body: { pathname: file.pathname }, method: "POST" },
        ),
      "The link wasn't made",
    );

  async function open(file: StoredFile) {
    // Opened straight away, as browsers block windows that come later.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const link = await urlOf(file);
    if (tab && link) tab.location.href = link.url;
    else tab?.close();
  }

  async function copy(file: StoredFile) {
    const link = await urlOf(file);
    if (!link) return;
    await navigator.clipboard.writeText(link.url);
    toast.success(
      link.expiresAt ? "Link copied. It works for an hour." : "Link copied",
    );
  }

  async function loadMore() {
    setBusy(true);
    const next = await act(
      () =>
        apiRequest<StoredFilePage>(
          `${listPath}&${new URLSearchParams({ cursor: cursor ?? "" })}`,
          "The files didn't load",
        ),
      "The files didn't load",
    );
    if (next) {
      setMore({
        cursor: next.cursor,
        files: [...(more?.files ?? []), ...next.files],
      });
    }
    setBusy(false);
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    const done = await act(
      () =>
        apiRequest(path, "The file wasn't deleted", {
          body: { pathnames: [deleting.pathname] },
          method: "DELETE",
        }),
      "The file wasn't deleted",
    );
    setBusy(false);
    if (!done) return;
    toast.success("File deleted");
    setDeleting(null);
    refresh();
  }

  const uploadButton = (
    <Button
      data-icon-trigger
      disabled={sending !== null}
      onClick={() => input.current?.click()}
      size="sm"
      variant="hero"
    >
      {sending ? <Spinner /> : <LiveFileUp strokeWidth={2} />}
      {sending ? "Uploading…" : "Upload files"}
    </Button>
  );

  return (
    <DashCard
      aria-label="Files"
      className={cn(over && "ring-2 ring-primary/60")}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping is extra; the button does the same. */}
      <div
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setOver(false);
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void upload([...event.dataTransfer.files], visibility);
        }}
      >
        <DashCardHeader
          action={
            <>
              <SegmentedControl
                aria-label="New files are"
                onChange={setVisibility}
                options={[
                  { label: "Public", value: "public" },
                  { label: "Private", value: "private" },
                ]}
                value={visibility}
              />
              {uploadButton}
            </>
          }
          className="flex-wrap"
          description={
            sending
              ? `Sending ${sending}`
              : visibility === "public"
                ? "Drop files here. Anyone with the link can open them."
                : "Drop files here. They open only with a link that runs out."
          }
          icon={LiveCloud}
          title="Files"
        />
        <input
          aria-label="Choose files"
          className="sr-only"
          multiple
          onChange={(event) => {
            void upload([...(event.target.files ?? [])], visibility);
            event.target.value = "";
          }}
          ref={input}
          tabIndex={-1}
          type="file"
        />
        {files.length || query ? (
          <div className="p-5 pb-2">
            <DashboardSearchInput
              clearable
              onValueChange={(value) => {
                setQuery(value);
                setMore(null);
              }}
              placeholder="Path starts with…"
              value={query}
            />
          </div>
        ) : null}
        {error ? (
          <p className="p-5 text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <div className="grid min-h-48 place-items-center">
            <Spinner />
          </div>
        ) : files.length ? (
          <div
            className={cn(
              "divide-y divide-hairline p-1.5 transition-opacity",
              loading && "opacity-60",
            )}
          >
            {files.map((file) => (
              <FileRow
                file={file}
                key={file.pathname}
                onCopy={() => void copy(file)}
                onDelete={() => setDeleting(file)}
                onOpen={() => void open(file)}
              />
            ))}
          </div>
        ) : query ? (
          <p className="py-14 text-center text-[13px] text-muted-foreground">
            No file's path starts with “{query}”.
          </p>
        ) : (
          <EmptyState
            description="Drop some here, or let your app's users upload theirs with the code below."
            glyph={LiveCloud}
            title="No files yet"
          />
        )}
        {cursor ? (
          <div className="flex justify-center border-t border-hairline p-3">
            <Button
              disabled={busy}
              onClick={() => void loadMore()}
              size="sm"
              variant="quiet"
            >
              Show more
            </Button>
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        busy={busy}
        confirmLabel="Delete file"
        description="It can't be brought back. Copies already saved by people's browsers can last an hour more."
        onConfirm={() => void remove()}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        open={deleting !== null}
        title={`Delete ${deleting?.pathname ?? "this file"}?`}
      />
    </DashCard>
  );
}
