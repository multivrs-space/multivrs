"use client";

import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronDown,
  KeyRound,
  Link2,
  Maximize2,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DASH_MENU, DASH_MENU_ITEM } from "@/components/dashboard/menu";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  DatabaseCell,
  DatabaseSort,
  DatabaseTableColumn,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";
import { isBool, isJson, textOf } from "./api";

/** The cell being edited in place. */
interface Editing {
  row: number;
  column: number;
  value: string;
}

function CellValue({ value, type }: { value: DatabaseCell; type: string }) {
  if (value === null) {
    return <span className="text-muted-foreground/45 italic">NULL</span>;
  }
  if (typeof value === "boolean" || isBool(type)) {
    const on = value === true || value === "true";
    return (
      <span
        className={
          on
            ? "text-emerald-700 dark:text-emerald-300"
            : "text-muted-foreground"
        }
      >
        {String(value)}
      </span>
    );
  }
  if (value === "") {
    return <span className="text-muted-foreground/45 italic">empty</span>;
  }
  return <>{String(value)}</>;
}

/**
 * A table's rows as an editable grid: tick rows to delete them, double-click
 * a cell to change it, or open the whole row. Column menus sort and drop.
 */
export function EditorGrid({
  columns,
  rows,
  editable,
  firstRowNumber,
  selected,
  sort,
  onToggleRow,
  onToggleAll,
  onSaveCell,
  onOpenRow,
  onSort,
  onDropColumn,
}: {
  columns: DatabaseTableColumn[];
  rows: DatabaseCell[][];
  /** Rows can be changed: a table with a primary key, and edit access. */
  editable: boolean;
  firstRowNumber: number;
  selected: Set<number>;
  sort: DatabaseSort[];
  onToggleRow: (row: number) => void;
  onToggleAll: (all: boolean) => void;
  onSaveCell: (
    row: number,
    column: number,
    value: string | null,
  ) => Promise<void>;
  onOpenRow: (row: number) => void;
  onSort: (column: string, direction: "asc" | "desc" | null) => void;
  /** Null when columns can't be dropped. */
  onDropColumn: ((column: string) => void) | null;
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const allSelected = rows.length > 0 && selected.size === rows.length;

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  function startEditing(row: number, column: number) {
    const definition = columns[column];
    if (!editable || !definition || definition.generated) return;
    // JSON and long text are easier in the row panel.
    if (isJson(definition.type)) {
      onOpenRow(row);
      return;
    }
    setEditing({
      row,
      column,
      value: textOf(rows[row]?.[column] ?? null) ?? "",
    });
  }

  async function commit(value: string | null) {
    if (!editing) return;
    const before = textOf(rows[editing.row]?.[editing.column] ?? null);
    if (value === before) {
      setEditing(null);
      return;
    }
    setSaving(true);
    try {
      await onSaveCell(editing.row, editing.column, value);
      setEditing(null);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
      <table className="w-max min-w-full border-separate border-spacing-0 font-geist-mono text-[12.5px]">
        <thead className="sticky top-0 z-10">
          <tr>
            <th className="sticky left-0 z-20 w-[68px] border-b border-hairline bg-card px-3 py-2">
              {editable ? (
                <Checkbox
                  aria-label="Select every row on this page"
                  checked={allSelected}
                  onCheckedChange={(value) => onToggleAll(value === true)}
                />
              ) : null}
            </th>
            {columns.map((column) => {
              const sorted = sort.find((item) => item.column === column.name);
              return (
                <th
                  className="min-w-[170px] max-w-[340px] border-b border-l border-hairline bg-card p-0 text-left font-normal"
                  key={column.name}
                  scope="col"
                >
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        className="group flex w-full items-center gap-1.5 px-3 py-2 text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]"
                        type="button"
                      >
                        {column.primary ? (
                          <KeyRound
                            aria-label="Primary key"
                            className="size-3 shrink-0 text-amber-600 dark:text-amber-300"
                          />
                        ) : column.references ? (
                          <Link2
                            aria-label={`Points at ${column.references.table}.${column.references.column}`}
                            className="size-3 shrink-0 text-primary"
                          />
                        ) : null}
                        <span className="truncate font-medium text-foreground">
                          {column.name}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {column.type}
                        </span>
                        {sorted ? (
                          sorted.direction === "asc" ? (
                            <ArrowUpNarrowWide className="size-3 shrink-0 text-primary" />
                          ) : (
                            <ArrowDownWideNarrow className="size-3 shrink-0 text-primary" />
                          )
                        ) : null}
                        <ChevronDown className="ml-auto size-3 shrink-0 text-muted-foreground/50 opacity-0 group-hover:opacity-100" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className={DASH_MENU}>
                      <DropdownMenuItem
                        className={DASH_MENU_ITEM}
                        onSelect={() => onSort(column.name, "asc")}
                      >
                        <ArrowUpNarrowWide className="size-3.5" />
                        Sort ascending
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={DASH_MENU_ITEM}
                        onSelect={() => onSort(column.name, "desc")}
                      >
                        <ArrowDownWideNarrow className="size-3.5" />
                        Sort descending
                      </DropdownMenuItem>
                      {sorted ? (
                        <DropdownMenuItem
                          className={DASH_MENU_ITEM}
                          onSelect={() => onSort(column.name, null)}
                        >
                          Remove this sort
                        </DropdownMenuItem>
                      ) : null}
                      {onDropColumn && !column.primary ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className={cn(DASH_MENU_ITEM, "text-destructive")}
                            onSelect={() => onDropColumn(column.name)}
                          >
                            <Trash2 className="size-3.5" />
                            Delete column
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <span className="sr-only">
                    {column.nullable ? "nullable" : "not null"}
                  </span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => {
            const ticked = selected.has(rowIndex);
            return (
              <tr
                className={cn(
                  "group/row",
                  ticked ? "bg-primary/[0.06]" : "hover:bg-foreground/[0.025]",
                )}
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional on a page
                key={rowIndex}
              >
                <td className="sticky left-0 z-[1] border-b border-hairline bg-card px-3 py-1.5">
                  <span className="flex items-center gap-2">
                    {editable ? (
                      <Checkbox
                        aria-label={`Select row ${firstRowNumber + rowIndex}`}
                        checked={ticked}
                        onCheckedChange={() => onToggleRow(rowIndex)}
                      />
                    ) : (
                      <span className="w-4 text-right text-[11px] text-muted-foreground/50 tabular-nums">
                        {firstRowNumber + rowIndex}
                      </span>
                    )}
                    <button
                      aria-label="Open this row"
                      className="grid size-5 place-items-center rounded text-muted-foreground/60 opacity-0 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100"
                      onClick={() => onOpenRow(rowIndex)}
                      type="button"
                    >
                      <Maximize2 className="size-3" />
                    </button>
                  </span>
                </td>
                {row.map((value, columnIndex) => {
                  const column = columns[columnIndex];
                  const here =
                    editing?.row === rowIndex && editing.column === columnIndex;
                  return (
                    <td
                      className={cn(
                        "max-w-[340px] border-b border-l border-hairline p-0",
                        here &&
                          "outline outline-2 -outline-offset-2 outline-primary",
                      )}
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                      key={columnIndex}
                      onDoubleClick={() => startEditing(rowIndex, columnIndex)}
                      title={
                        here
                          ? undefined
                          : value === null
                            ? "NULL"
                            : String(value)
                      }
                    >
                      {here && editing ? (
                        <span className="flex items-center">
                          <input
                            aria-label={`New value for ${column?.name}`}
                            className="w-full min-w-0 bg-transparent px-3 py-1.5 outline-none"
                            disabled={saving}
                            onChange={(event) =>
                              setEditing({
                                ...editing,
                                value: event.target.value,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void commit(editing.value);
                              } else if (event.key === "Escape") {
                                setEditing(null);
                              }
                            }}
                            ref={input}
                            value={editing.value}
                          />
                          {column?.nullable ? (
                            <button
                              className="mr-1 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-foreground/10"
                              disabled={saving}
                              onClick={() => void commit(null)}
                              onMouseDown={(event) => event.preventDefault()}
                              type="button"
                            >
                              NULL
                            </button>
                          ) : null}
                        </span>
                      ) : (
                        <span className="block truncate px-3 py-1.5">
                          <CellValue type={column?.type ?? ""} value={value} />
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
