"use client";

import { Boxes, Plus, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { Spinner } from "@/components/dashboard/Spinner";
import { Button } from "@/components/ui/button";
import { useApiResource } from "@/features/dashboard/lib/api-resource";
import {
  type DatabaseCollections,
  type DocumentCollection,
  MOST_COUNTED,
} from "@/features/dashboard/types/database-documents.types";
import { cn } from "@/lib/utils";
import { CollectionDialog } from "./CollectionDialog";
import { CollectionDocuments } from "./CollectionDocuments";

/** The database's collections of JSON documents, and what's in them. */
export function DocumentsView({
  apiHref,
  databaseId,
}: {
  apiHref: string;
  databaseId: string;
}) {
  const path = `/api/databases/${databaseId}/documents`;
  const { data, error, loading, reload } = useApiResource<DatabaseCollections>(
    path,
    "The collections didn't load",
  );
  const [active, setActive] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const collections = data?.collections ?? [];
  const current = collections.find((one) => one.name === active);
  const listed = collections.filter((one) =>
    one.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  useEffect(() => {
    // Open the first one, and move on from one that was deleted.
    if (data && !data.collections.some((one) => one.name === active)) {
      setActive(data.collections[0]?.name ?? null);
    }
  }, [data, active]);

  if (!data) {
    return error ? (
      <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
    ) : (
      <div className="grid min-h-48 place-items-center">
        <Spinner />
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      {data.apiOn ? null : (
        <p className="rounded-tile border border-hairline bg-card px-4 py-2.5 text-[12.5px] text-muted-foreground">
          Your app reaches documents through the database's API, which is off.{" "}
          <Link className="text-foreground underline" href={apiHref}>
            Turn it on
          </Link>
        </p>
      )}
      <div className="flex min-h-[520px] flex-col overflow-hidden rounded-tile border border-hairline bg-card md:h-[calc(100dvh-12.5rem)] md:flex-row">
        <aside className="flex shrink-0 flex-col border-b border-hairline md:w-60 md:border-r md:border-b-0">
          <div className="space-y-2 border-b border-hairline p-3">
            {data.canEdit ? (
              <Button
                className="w-full justify-start"
                onClick={() => setAdding(true)}
                size="sm"
                type="button"
                variant="secondary"
              >
                <Plus />
                New collection
              </Button>
            ) : null}
            <div className="flex gap-1.5">
              <label className="relative block flex-1">
                <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  aria-label="Search collections"
                  className={cn(
                    DASH_FIELD,
                    "h-8 w-full border pr-2 pl-8 outline-none",
                  )}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search"
                  value={search}
                />
              </label>
              <Button
                aria-label="Refresh collections"
                disabled={loading}
                onClick={reload}
                size="icon-sm"
                type="button"
                variant="quiet"
              >
                <RefreshCw className={cn(loading && "animate-spin")} />
              </Button>
            </div>
          </div>
          <nav className="max-h-48 min-h-0 flex-1 overflow-y-auto p-1.5 md:max-h-none">
            {listed.length ? (
              listed.map((one) => (
                <button
                  className={cn(
                    "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                    active === one.name &&
                      "bg-foreground/[0.06] text-foreground",
                  )}
                  key={one.name}
                  onClick={() => setActive(one.name)}
                  type="button"
                >
                  <Boxes className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-geist-mono">
                    {one.name}
                  </span>
                  <span className="text-[11.5px] tabular-nums">
                    {countOf(one)}
                  </span>
                </button>
              ))
            ) : (
              <p className="p-2 text-[12px] text-muted-foreground">
                {search ? "No collections match." : "No collections yet."}
              </p>
            )}
          </nav>
        </aside>
        {current ? (
          <CollectionDocuments
            canEdit={data.canEdit}
            collection={current}
            key={current.name}
            onChanged={reload}
            path={`${path}/${current.name}`}
            trustsSignIns={data.trustsSignIns}
          />
        ) : (
          <section className="grid flex-1 place-items-center p-8 text-center">
            <div className="max-w-sm space-y-3">
              <Boxes className="mx-auto size-8 text-muted-foreground/50" />
              <p className="text-[14px] font-medium">
                Keep JSON without making tables first
              </p>
              <p className="text-[12.5px] text-muted-foreground">
                A collection holds documents of any shape, in this same
                database. Pages can read, change and watch them, held to rules
                you choose.
              </p>
              {data.canEdit ? (
                <Button
                  onClick={() => setAdding(true)}
                  size="sm"
                  type="button"
                  variant="hero"
                >
                  <Plus />
                  New collection
                </Button>
              ) : null}
            </div>
          </section>
        )}
      </div>
      {adding ? (
        <CollectionDialog
          onClose={() => setAdding(false)}
          onMade={(name) => {
            reload();
            setActive(name);
          }}
          path={path}
        />
      ) : null}
    </div>
  );
}

function countOf({ documents }: DocumentCollection): string {
  return documents > MOST_COUNTED
    ? `${MOST_COUNTED.toLocaleString("en-US")}+`
    : documents.toLocaleString("en-US");
}
