"use client";

import { Plus, RefreshCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { Spinner } from "@/components/dashboard/Spinner";
import { Button } from "@/components/ui/button";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type {
  DocumentCollection,
  DocumentPage,
  StoredDocument,
} from "@/features/dashboard/types/database-documents.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { CollectionSettings } from "./CollectionSettings";
import { DocumentSheet } from "./DocumentSheet";

const DATE = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

/** One collection's documents, newest first. */
export function CollectionDocuments({
  canEdit,
  collection,
  onChanged,
  path,
  trustsSignIns,
}: {
  canEdit: boolean;
  collection: DocumentCollection;
  onChanged: () => void;
  path: string;
  trustsSignIns: boolean;
}) {
  const [id, setId] = useState("");
  const [looking, setLooking] = useState("");
  const { data, error, loading, reload } = useApiResource<DocumentPage>(
    looking ? `${path}?id=${encodeURIComponent(looking)}` : path,
    "The documents didn't load",
  );
  const [more, setMore] = useState<{
    of: DocumentPage;
    pages: DocumentPage[];
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editing, setEditing] = useState<StoredDocument | "new" | null>(null);
  const [settings, setSettings] = useState(false);
  // Pages after the first belong to the first as it was.
  const pages = data ? [data, ...(more?.of === data ? more.pages : [])] : [];
  const documents = pages.flatMap((page) => page.documents);
  const next = pages.at(-1)?.next ?? null;

  function changed() {
    reload();
    onChanged();
  }

  async function loadMore() {
    if (!data || !next) return;
    setLoadingMore(true);
    try {
      const page = await apiRequest<DocumentPage>(
        `${path}?after=${encodeURIComponent(next)}`,
        "The next ones didn't load",
      );
      setMore({ of: data, pages: [...pages.slice(1), page] });
    } catch (failure) {
      toast.error(readableError(failure, "The next ones didn't load"));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
        <form
          className="min-w-40 flex-1 sm:max-w-72"
          onSubmit={(event) => {
            event.preventDefault();
            setLooking(id.trim());
          }}
        >
          <input
            aria-label="Find a document by its id"
            className={cn(
              DASH_FIELD,
              "h-8 w-full border px-2.5 font-geist-mono outline-none",
            )}
            onChange={(event) => {
              setId(event.target.value);
              if (!event.target.value) setLooking("");
            }}
            placeholder="Find by _id, then ↵"
            value={id}
          />
        </form>
        <div className="ml-auto flex items-center gap-2">
          <Button
            aria-label="Refresh"
            disabled={loading}
            onClick={changed}
            size="icon-sm"
            type="button"
            variant="quiet"
          >
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
          {canEdit ? (
            <>
              <Button
                onClick={() => setSettings(true)}
                size="sm"
                type="button"
                variant="raised"
              >
                <Settings2 />
                Rules & indexes
              </Button>
              <Button
                onClick={() => setEditing("new")}
                size="sm"
                type="button"
                variant="hero"
              >
                <Plus />
                Add
              </Button>
            </>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="p-6 text-[13px] text-destructive">{error}</p>
        ) : !data ? (
          <div className="grid h-40 place-items-center">
            <Spinner />
          </div>
        ) : documents.length ? (
          <ul className="divide-y divide-hairline">
            {documents.map((one) => (
              <li key={one.id}>
                <button
                  className="grid w-full gap-1 px-4 py-2.5 text-left hover:bg-foreground/[0.03]"
                  onClick={() => setEditing(one)}
                  type="button"
                >
                  <span className="flex items-baseline gap-3">
                    <span className="min-w-0 truncate font-geist-mono text-[12.5px]">
                      {one.id}
                    </span>
                    <span className="ml-auto shrink-0 text-[11.5px] text-muted-foreground">
                      {DATE.format(new Date(one.updatedAt))}
                    </span>
                  </span>
                  <span className="truncate font-geist-mono text-[12px] text-muted-foreground">
                    {JSON.stringify(one.body).slice(0, 400)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-6 text-[13px] text-muted-foreground">
            {looking ? "No document has that id." : "Nothing in here yet."}
          </p>
        )}
        {next ? (
          <div className="border-t border-hairline p-3 text-center">
            <Button
              disabled={loadingMore}
              onClick={() => void loadMore()}
              size="sm"
              type="button"
              variant="quiet"
            >
              {loadingMore ? "Loading…" : "Show more"}
            </Button>
          </div>
        ) : null}
      </div>
      {editing ? (
        <DocumentSheet
          canEdit={canEdit}
          collection={collection.name}
          document={editing === "new" ? null : editing}
          key={editing === "new" ? "new" : editing.id}
          onClose={() => setEditing(null)}
          onSaved={changed}
          path={`${path}/document`}
        />
      ) : null}
      {settings ? (
        <CollectionSettings
          collection={collection}
          onChanged={onChanged}
          onClose={() => setSettings(false)}
          path={path}
          trustsSignIns={trustsSignIns}
        />
      ) : null}
    </section>
  );
}
