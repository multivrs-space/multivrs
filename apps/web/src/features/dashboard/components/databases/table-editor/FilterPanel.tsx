"use client";

import { ListFilter, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  DatabaseFilter,
  DatabaseFilterOperator,
  DatabaseTableColumn,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";

const OPERATORS: { value: DatabaseFilterOperator; label: string }[] = [
  { value: "eq", label: "equals" },
  { value: "neq", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "gt", label: "greater than" },
  { value: "gte", label: "at least" },
  { value: "lt", label: "less than" },
  { value: "lte", label: "at most" },
  { value: "is_null", label: "is NULL" },
  { value: "not_null", label: "is not NULL" },
];

const needsValue = (operator: DatabaseFilterOperator) =>
  operator !== "is_null" && operator !== "not_null";

/** A button that opens a panel of filters, applied together. */
export function FilterPanel({
  columns,
  filters,
  onApply,
}: {
  columns: DatabaseTableColumn[];
  filters: DatabaseFilter[];
  onApply: (filters: DatabaseFilter[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<DatabaseFilter[]>(filters);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setDrafts(filters.length ? filters : []);
  }, [open, filters]);

  // Close on a click outside, but not on menus opened from inside.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (box.current?.contains(target)) return;
      if (target?.closest("[data-slot=select-content], [role=listbox]")) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const firstColumn = columns[0]?.name ?? "";
  function update(index: number, next: Partial<DatabaseFilter>) {
    setDrafts((current) =>
      current.map((item, at) => (at === index ? { ...item, ...next } : item)),
    );
  }

  return (
    <div className="relative" ref={box}>
      <Button
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        size="sm"
        type="button"
        variant={filters.length ? "secondary" : "quiet"}
      >
        <ListFilter />
        {filters.length ? `Filtered by ${filters.length}` : "Filter"}
      </Button>
      {open ? (
        <div
          className={cn(
            DASH_MENU,
            "absolute left-0 top-[calc(100%+6px)] z-30 w-[min(560px,90vw)] space-y-2 p-3 shadow-xl",
          )}
        >
          {drafts.length === 0 ? (
            <p className="px-1 py-2 text-[12.5px] text-muted-foreground">
              No filters. Add one to show only the rows that match.
            </p>
          ) : null}
          {drafts.map((filter, index) => (
            <div
              className="grid grid-cols-[1fr_1fr_1.2fr_auto] items-center gap-2"
              // biome-ignore lint/suspicious/noArrayIndexKey: filters are positional
              key={index}
            >
              <Select
                onValueChange={(value) =>
                  update(index, { column: value ?? firstColumn })
                }
                value={filter.column}
              >
                <SelectTrigger
                  aria-label="Column"
                  className={cn(DASH_FIELD, "w-full font-geist-mono")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {columns.map((column) => (
                    <SelectItem
                      className={cn(DASH_MENU_ITEM, "font-geist-mono")}
                      key={column.name}
                      value={column.name}
                    >
                      {column.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                onValueChange={(value) =>
                  update(index, {
                    operator: (value ?? "eq") as DatabaseFilterOperator,
                  })
                }
                value={filter.operator}
              >
                <SelectTrigger
                  aria-label="Condition"
                  className={cn(DASH_FIELD, "w-full")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {OPERATORS.map((operator) => (
                    <SelectItem
                      className={DASH_MENU_ITEM}
                      key={operator.value}
                      value={operator.value}
                    >
                      {operator.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                aria-label="Value"
                className={cn(DASH_FIELD, "font-geist-mono")}
                disabled={!needsValue(filter.operator)}
                onChange={(event) =>
                  update(index, { value: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    onApply(drafts);
                    setOpen(false);
                  }
                }}
                placeholder={needsValue(filter.operator) ? "Value" : ""}
                value={needsValue(filter.operator) ? (filter.value ?? "") : ""}
              />
              <Button
                aria-label="Remove filter"
                onClick={() =>
                  setDrafts((current) =>
                    current.filter((_, at) => at !== index),
                  )
                }
                size="icon-sm"
                type="button"
                variant="quiet"
              >
                <X />
              </Button>
            </div>
          ))}
          <div className="flex items-center justify-between gap-2 pt-1">
            <Button
              disabled={!firstColumn}
              onClick={() =>
                setDrafts((current) => [
                  ...current,
                  { column: firstColumn, operator: "eq", value: "" },
                ])
              }
              size="sm"
              type="button"
              variant="quiet"
            >
              <Plus />
              Add filter
            </Button>
            <div className="flex gap-2">
              {filters.length ? (
                <Button
                  onClick={() => {
                    onApply([]);
                    setOpen(false);
                  }}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Clear
                </Button>
              ) : null}
              <Button
                onClick={() => {
                  onApply(drafts);
                  setOpen(false);
                }}
                size="sm"
                type="button"
                variant="hero"
              >
                Apply
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
