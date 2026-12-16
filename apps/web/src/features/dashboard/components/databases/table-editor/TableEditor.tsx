"use client";

import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { formatBytes } from "@/components/dashboard/lib/units";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { Spinner } from "@/components/dashboard/Spinner";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  DatabaseCell,
  DatabaseFilter,
  DatabaseSort,
  DatabaseTable,
  DatabaseTableRows,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";
import { readJson } from "../use-database-resource";
import { keyOf, tableApi } from "./api";
import { EditorGrid } from "./EditorGrid";
import { FilterPanel } from "./FilterPanel";
import { RowSheet } from "./RowSheet";
import { TableSheet } from "./TableSheet";

const PAGE_SIZES = [25, 50, 100, 500];

const keyOfTable = (table: Pick<DatabaseTable, "schema" | "name">) =>
  `${table.schema}.${table.name}`;

function splitKey(key: string) {
  const dot = key.indexOf(".");
  return { schema: key.slice(0, dot), name: key.slice(dot + 1) };
}

interface View {
  page: number;
  size: number;
  filters: DatabaseFilter[];
  sort: DatabaseSort[];
}

const FRESH_VIEW: View = { page: 0, size: 100, filters: [], sort: [] };

type Confirm =
  | { kind: "rows"; count: number }
  | { kind: "column"; column: string }
  | { kind: "table"; key: string };

/**
 * The table editor: tables on the left, open ones as tabs, and the chosen
 * table's rows in an editable grid with filters, sorting and paging.
 */
export function TableEditor({
  databaseId,
  initialTable,
  canEdit,
  sqlHref,
}: {
  databaseId: string;
  /** "schema.table" to open first. */
  initialTable: string | null;
  canEdit: boolean;
  /** The SQL editor, for people who can edit. */
  sqlHref: string | null;
}) {
  const api = useMemo(() => tableApi(databaseId), [databaseId]);
  const [tables, setTables] = useState<DatabaseTable[] | null>(null);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [schema, setSchema] = useState("public");
  const [search, setSearch] = useState("");
  const [tabs, setTabs] = useState<string[]>(
    initialTable ? [initialTable] : [],
  );
  const [active, setActive] = useState<string | null>(initialTable);
  const [views, setViews] = useState<Record<string, View>>({});
  const [data, setData] = useState<DatabaseTableRows | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [rowSheet, setRowSheet] = useState<{ row: number | null } | null>(null);
  const [tableSheet, setTableSheet] = useState<"table" | "column" | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);

  const view = (active && views[active]) || FRESH_VIEW;
  const setView = useCallback(
    (next: Partial<View>) => {
      if (!active) return;
      setViews((current) => ({
        ...current,
        [active]: { ...(current[active] ?? FRESH_VIEW), ...next },
      }));
    },
    [active],
  );

  const loadTables = useCallback(async () => {
    setTablesError(null);
    try {
      const list = await readJson<DatabaseTable[]>(
        await fetch(`/api/databases/${databaseId}/tables`),
        "The tables didn't load",
      );
      setTables(list);
      return list;
    } catch (error) {
      setTablesError(
        error instanceof Error ? error.message : "The tables didn't load",
      );
      return null;
    }
  }, [databaseId]);

  useEffect(() => {
    void loadTables().then((list) => {
      if (!list?.length || initialTable) return;
      // Open the first table so the editor isn't empty.
      const first = list.find((table) => table.schema === "public") ?? list[0];
      if (first) {
        setTabs([keyOfTable(first)]);
        setActive(keyOfTable(first));
      }
    });
  }, [loadTables, initialTable]);

  // Keep the open table in the address, so a reload or a shared link opens it.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (active) url.searchParams.set("table", active);
    else url.searchParams.delete("table");
    window.history.replaceState(window.history.state, "", url);
  }, [active]);

  // One key for everything a page of rows depends on, so the effect runs
  // when any of it changes and not when an equal view is rebuilt.
  const request = JSON.stringify({ active, view, tick });
  useEffect(() => {
    const { active: key, view: wanted } = JSON.parse(request) as {
      active: string | null;
      view: View;
    };
    if (!key) {
      setData(null);
      return;
    }
    let cancelled = false;
    const { schema: tableSchema, name } = splitKey(key);
    setLoading(true);
    setRowsError(null);
    setSelected(new Set());
    api
      .read(tableSchema, name, wanted)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setData(null);
          setRowsError(
            error instanceof Error ? error.message : "The rows didn't load",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, request]);

  const schemas = useMemo(
    () => [...new Set((tables ?? []).map((table) => table.schema))],
    [tables],
  );
  const listed = (tables ?? []).filter(
    (table) =>
      table.schema === schema &&
      table.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  function open(key: string) {
    setTabs((current) => (current.includes(key) ? current : [...current, key]));
    setActive(key);
  }

  function close(key: string) {
    setTabs((current) => {
      const next = current.filter((item) => item !== key);
      if (active === key) setActive(next.at(-1) ?? null);
      return next;
    });
  }

  const reload = () => setTick((value) => value + 1);
  const current = active ? splitKey(active) : null;
  const editable = canEdit && Boolean(data?.editable);

  function replaceRow(index: number, row: DatabaseCell[]) {
    setData((value) =>
      value
        ? {
            ...value,
            rows: value.rows.map((item, at) => (at === index ? row : item)),
          }
        : value,
    );
  }

  async function saveCell(
    rowIndex: number,
    columnIndex: number,
    value: string | null,
  ) {
    if (!data || !current) return;
    const column = data.columns[columnIndex];
    const row = data.rows[rowIndex];
    if (!column || !row) return;
    try {
      const saved = await api.update(
        current.schema,
        current.name,
        keyOf(data.columns, row),
        {
          [column.name]: value,
        },
      );
      replaceRow(rowIndex, saved.row);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "The change wasn't saved",
      );
      throw error;
    }
  }

  async function confirmAction() {
    if (!confirm || !current || !data) return;
    setBusy(true);
    try {
      if (confirm.kind === "rows") {
        const keys = [...selected].map((index) =>
          keyOf(data.columns, data.rows[index] ?? []),
        );
        const { deleted } = await api.remove(
          current.schema,
          current.name,
          keys,
        );
        toast.success(`${deleted} ${deleted === 1 ? "row" : "rows"} deleted`);
        reload();
      } else if (confirm.kind === "column") {
        await api.dropColumn(current.schema, current.name, confirm.column);
        toast.success(`${confirm.column} deleted`);
        reload();
      } else {
        const target = splitKey(confirm.key);
        await api.dropTable(target.schema, target.name);
        toast.success(`${target.name} deleted`);
        close(confirm.key);
        await loadTables();
      }
      setConfirm(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }

  const sheetRow = rowSheet?.row ?? null;
  const pages = data ? Math.max(1, Math.ceil(data.total / view.size)) : 1;

  return (
    <div className="flex h-[calc(100dvh-12.5rem)] min-h-[520px] overflow-hidden rounded-tile border border-hairline bg-card">
      {/* Tables */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-hairline">
        <div className="space-y-2 border-b border-hairline p-3">
          {schemas.length > 1 ? (
            <Select
              onValueChange={(value) => setSchema(value ?? "public")}
              value={schema}
            >
              <SelectTrigger
                aria-label="Schema"
                className={cn(DASH_FIELD, "h-8 w-full font-geist-mono")}
              >
                <span className="text-muted-foreground">schema</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={DASH_MENU}>
                {schemas.map((name) => (
                  <SelectItem
                    className={cn(DASH_MENU_ITEM, "font-geist-mono")}
                    key={name}
                    value={name}
                  >
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {canEdit ? (
            <Button
              className="w-full justify-start"
              onClick={() => setTableSheet("table")}
              size="sm"
              type="button"
              variant="secondary"
            >
              <Plus />
              New table
            </Button>
          ) : null}
          <label className="relative block">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label="Search tables"
              className={cn(
                DASH_FIELD,
                "h-8 w-full border pl-8 pr-2 outline-none",
              )}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search tables"
              value={search}
            />
          </label>
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {tablesError ? (
            <p className="p-2 text-[12px] text-destructive">{tablesError}</p>
          ) : !tables ? (
            <div className="grid place-items-center p-6">
              <Spinner />
            </div>
          ) : listed.length === 0 ? (
            <p className="p-2 text-[12px] text-muted-foreground">
              {search ? "No tables match." : "No tables yet."}
            </p>
          ) : (
            listed.map((table) => {
              const key = keyOfTable(table);
              const Icon = table.kind === "view" ? Eye : Table2;
              return (
                <button
                  className={cn(
                    "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                    active === key && "bg-foreground/[0.06] text-foreground",
                  )}
                  key={key}
                  onClick={() => open(key)}
                  title={`${table.rowEstimate ?? "?"} rows · ${formatBytes(table.bytes)}`}
                  type="button"
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate font-geist-mono">{table.name}</span>
                </button>
              );
            })
          )}
        </nav>
      </aside>

      {/* The open table */}
      <section className="flex min-w-0 flex-1 flex-col">
        {tabs.length ? (
          <div className="flex shrink-0 items-end gap-px overflow-x-auto border-b border-hairline bg-foreground/[0.015] px-2 pt-1.5">
            {tabs.map((key) => (
              <div
                className={cn(
                  "group flex items-center gap-1.5 rounded-t-control border border-b-0 px-3 py-1.5 text-[12.5px]",
                  key === active
                    ? "border-hairline bg-card text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
                key={key}
              >
                <button
                  className="flex items-center gap-1.5 font-geist-mono"
                  onClick={() => setActive(key)}
                  type="button"
                >
                  <Table2 className="size-3.5" />
                  {splitKey(key).name}
                </button>
                <button
                  aria-label={`Close ${splitKey(key).name}`}
                  className="rounded p-0.5 opacity-50 hover:bg-foreground/10 hover:opacity-100"
                  onClick={() => close(key)}
                  type="button"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {!active || !current ? (
          <div className="grid flex-1 place-items-center p-8 text-center">
            <div className="max-w-sm space-y-3">
              <Table2 className="mx-auto size-8 text-muted-foreground/50" />
              <p className="text-[14px] font-medium">
                {tables?.length
                  ? "Pick a table on the left"
                  : "This database has no tables yet"}
              </p>
              <p className="text-[12.5px] text-muted-foreground">
                {canEdit
                  ? "Create one with New table, or write CREATE TABLE in the SQL editor."
                  : "Tables appear here once someone creates them."}
              </p>
              {canEdit ? (
                <div className="flex justify-center gap-2">
                  <Button
                    onClick={() => setTableSheet("table")}
                    size="sm"
                    type="button"
                    variant="hero"
                  >
                    <Plus />
                    New table
                  </Button>
                  {sqlHref ? (
                    <Link
                      className={buttonVariants({
                        size: "sm",
                        variant: "quiet",
                      })}
                      href={sqlHref}
                    >
                      Open SQL editor
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            {/* Toolbar */}
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
              <FilterPanel
                columns={data?.columns ?? []}
                filters={view.filters}
                onApply={(filters) => setView({ filters, page: 0 })}
              />
              {view.sort.map((sort) => (
                <span
                  className="flex items-center gap-1 rounded-full border border-hairline px-2 py-0.5 font-geist-mono text-[11.5px] text-muted-foreground"
                  key={sort.column}
                >
                  {sort.direction === "asc" ? (
                    <ArrowUpNarrowWide className="size-3" />
                  ) : (
                    <ArrowDownWideNarrow className="size-3" />
                  )}
                  {sort.column}
                  <button
                    aria-label={`Stop sorting by ${sort.column}`}
                    className="rounded-full hover:text-foreground"
                    onClick={() =>
                      setView({
                        sort: view.sort.filter(
                          (item) => item.column !== sort.column,
                        ),
                      })
                    }
                    type="button"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {data && !data.editable ? (
                <span className="text-[11.5px] text-muted-foreground">
                  {data.kind === "view"
                    ? "A view: read only"
                    : "No primary key: rows can't be edited here"}
                </span>
              ) : null}
              <div className="ml-auto flex items-center gap-2">
                {selected.size ? (
                  <Button
                    onClick={() =>
                      setConfirm({ kind: "rows", count: selected.size })
                    }
                    size="sm"
                    type="button"
                    variant="destructive"
                  >
                    <Trash2 />
                    Delete {selected.size}{" "}
                    {selected.size === 1 ? "row" : "rows"}
                  </Button>
                ) : null}
                <Button
                  aria-label="Refresh"
                  disabled={loading}
                  onClick={reload}
                  size="icon-sm"
                  type="button"
                  variant="quiet"
                >
                  <RefreshCw className={cn(loading && "animate-spin")} />
                </Button>
                {canEdit && data?.kind === "table" ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="sm" type="button" variant="hero">
                        <Plus />
                        Insert
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={DASH_MENU}>
                      <DropdownMenuItem
                        className={DASH_MENU_ITEM}
                        onSelect={() => setRowSheet({ row: null })}
                      >
                        <Rows3 className="size-3.5" />
                        Insert row
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={DASH_MENU_ITEM}
                        onSelect={() => setTableSheet("column")}
                      >
                        <Columns3 className="size-3.5" />
                        Insert column
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
                {canEdit ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        aria-label="Table actions"
                        size="icon-sm"
                        type="button"
                        variant="quiet"
                      >
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className={DASH_MENU}>
                      {sqlHref ? (
                        <DropdownMenuItem asChild className={DASH_MENU_ITEM}>
                          <Link href={sqlHref}>Query it in SQL</Link>
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className={cn(DASH_MENU_ITEM, "text-destructive")}
                        onSelect={() =>
                          setConfirm({ kind: "table", key: active })
                        }
                      >
                        <Trash2 className="size-3.5" />
                        Delete {data?.kind === "view" ? "view" : "table"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </div>

            {/* Rows */}
            {rowsError ? (
              <div className="grid flex-1 place-items-center p-8 text-center">
                <div className="space-y-3">
                  <p className="text-[13px] text-destructive">{rowsError}</p>
                  <Button
                    onClick={reload}
                    size="sm"
                    type="button"
                    variant="quiet"
                  >
                    Try again
                  </Button>
                </div>
              </div>
            ) : !data ? (
              <div className="grid flex-1 place-items-center">
                <Spinner />
              </div>
            ) : (
              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col",
                  loading && "opacity-60",
                )}
              >
                <EditorGrid
                  columns={data.columns}
                  editable={editable}
                  firstRowNumber={data.offset + 1}
                  onDropColumn={
                    canEdit && data.kind === "table"
                      ? (column) => setConfirm({ kind: "column", column })
                      : null
                  }
                  onOpenRow={(row) => setRowSheet({ row })}
                  onSaveCell={saveCell}
                  onSort={(column, direction) =>
                    setView({
                      page: 0,
                      sort: direction
                        ? [{ column, direction }]
                        : view.sort.filter((item) => item.column !== column),
                    })
                  }
                  onToggleAll={(all) =>
                    setSelected(
                      all
                        ? new Set(data.rows.map((_, index) => index))
                        : new Set(),
                    )
                  }
                  onToggleRow={(row) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (next.has(row)) next.delete(row);
                      else next.add(row);
                      return next;
                    })
                  }
                  rows={data.rows}
                  selected={selected}
                  sort={view.sort}
                />
                {data.rows.length === 0 ? (
                  <p className="border-t border-hairline px-4 py-6 text-center text-[12.5px] text-muted-foreground">
                    {view.filters.length
                      ? "No rows match these filters."
                      : "This table is empty."}
                  </p>
                ) : null}
              </div>
            )}

            {/* Paging */}
            <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline px-3 py-2 text-[12px] text-muted-foreground">
              <Button
                aria-label="Previous page"
                disabled={view.page === 0 || loading}
                onClick={() => setView({ page: view.page - 1 })}
                size="icon-sm"
                type="button"
                variant="quiet"
              >
                <ChevronLeft />
              </Button>
              <span>
                Page {view.page + 1} of {pages}
              </span>
              <Button
                aria-label="Next page"
                disabled={!data?.hasMore || loading}
                onClick={() => setView({ page: view.page + 1 })}
                size="icon-sm"
                type="button"
                variant="quiet"
              >
                <ChevronRight />
              </Button>
              <Select
                onValueChange={(value) =>
                  setView({ size: Number(value ?? 100), page: 0 })
                }
                value={String(view.size)}
              >
                <SelectTrigger
                  aria-label="Rows per page"
                  className={cn(DASH_FIELD, "h-7 w-auto gap-1 text-[12px]")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {PAGE_SIZES.map((size) => (
                    <SelectItem
                      className={DASH_MENU_ITEM}
                      key={size}
                      value={String(size)}
                    >
                      {size} rows
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="tabular-nums">
                {data
                  ? `${data.total.toLocaleString()} ${data.total === 1 ? "record" : "records"}`
                  : ""}
              </span>
            </div>
          </>
        )}
      </section>

      {data && current ? (
        <RowSheet
          columns={data.columns}
          editable={canEdit && (sheetRow === null || data.editable)}
          onOpenChange={(value) => {
            if (!value) setRowSheet(null);
          }}
          onSave={async (values) => {
            if (sheetRow === null) {
              await api.insert(current.schema, current.name, values);
              toast.success("Row added");
              reload();
            } else {
              const row = data.rows[sheetRow];
              if (!row) return;
              const saved = await api.update(
                current.schema,
                current.name,
                keyOf(data.columns, row),
                values,
              );
              replaceRow(sheetRow, saved.row);
              toast.success("Row saved");
            }
            await loadTables();
          }}
          open={rowSheet !== null}
          row={sheetRow === null ? null : (data.rows[sheetRow] ?? null)}
          table={current.name}
        />
      ) : null}

      <TableSheet
        addingTo={tableSheet === "column" ? (current?.name ?? null) : null}
        onAddColumn={async (column) => {
          if (!current) return;
          await api.addColumn(current.schema, current.name, column);
          toast.success(`${column.name} added`);
          reload();
        }}
        onCreateTable={async (name, columns) => {
          await api.createTable(schema, name, columns);
          toast.success(`${name} created`);
          await loadTables();
          open(`${schema}.${name}`);
        }}
        onOpenChange={(value) => {
          if (!value) setTableSheet(null);
        }}
        open={tableSheet !== null}
        schema={schema}
      />

      <ConfirmDialog
        busy={busy}
        confirmLabel="Delete"
        description={
          confirm?.kind === "rows"
            ? "They're removed from the database straight away. This can't be undone, except by restoring a backup."
            : confirm?.kind === "column"
              ? `Every value in ${confirm.column} is lost. Anything that reads it will start failing.`
              : "It's dropped with all of its rows. Postgres refuses if another table or view still depends on it."
        }
        onConfirm={() => void confirmAction()}
        onOpenChange={(value) => {
          if (!value) setConfirm(null);
        }}
        open={confirm !== null}
        title={
          confirm?.kind === "rows"
            ? `Delete ${confirm.count} ${confirm.count === 1 ? "row" : "rows"}?`
            : confirm?.kind === "column"
              ? `Delete the column ${confirm.column}?`
              : `Delete ${current?.name ?? "this table"}?`
        }
      />
    </div>
  );
}
