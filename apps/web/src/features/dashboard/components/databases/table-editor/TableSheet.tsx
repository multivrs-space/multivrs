"use client";

import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  DATABASE_COLUMN_TYPES,
  type DatabaseColumnType,
  type DatabaseNewColumn,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";

const TYPE_LABELS: Record<DatabaseColumnType, string> = {
  identity: "int8 · auto-numbered",
  uuid: "uuid",
  text: "text",
  varchar: "varchar",
  int4: "int4",
  int8: "int8",
  numeric: "numeric",
  float8: "float8",
  bool: "bool",
  date: "date",
  time: "time",
  timestamp: "timestamp",
  timestamptz: "timestamptz",
  json: "json",
  jsonb: "jsonb",
  bytea: "bytea",
};

/** Defaults that make sense for each type, offered by name. */
const SUGGESTED_DEFAULTS: Partial<Record<DatabaseColumnType, string[]>> = {
  uuid: ["gen_random_uuid()"],
  timestamptz: ["now()"],
  timestamp: ["now()"],
  date: ["now()"],
  bool: ["true", "false"],
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

let nextId = 0;
type Draft = DatabaseNewColumn & { id: number };

function draft(column: Partial<DatabaseNewColumn>): Draft {
  nextId += 1;
  return {
    id: nextId,
    name: "",
    type: "text",
    nullable: true,
    primary: false,
    unique: false,
    default: null,
    ...column,
  };
}

const STARTER = (): Draft[] => [
  draft({ name: "id", type: "identity", nullable: false, primary: true }),
  draft({
    name: "created_at",
    type: "timestamptz",
    nullable: false,
    default: "now()",
  }),
];

function ColumnRow({
  column,
  single,
  onChange,
  onRemove,
}: {
  column: Draft;
  /** Adding one column to an existing table: no primary key choice. */
  single: boolean;
  onChange: (next: Partial<DatabaseNewColumn>) => void;
  onRemove: (() => void) | null;
}) {
  const suggestions = SUGGESTED_DEFAULTS[column.type] ?? [];
  const nameBad = column.name !== "" && !NAME.test(column.name);
  return (
    <div className="grid gap-2 rounded-tile border border-hairline p-3">
      <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
        <Input
          aria-invalid={nameBad}
          aria-label="Column name"
          className={cn(DASH_FIELD, "font-geist-mono")}
          onChange={(event) => onChange({ name: event.target.value })}
          placeholder="column_name"
          spellCheck={false}
          value={column.name}
        />
        <Select
          onValueChange={(value) => {
            const type = (value ?? "text") as DatabaseColumnType;
            onChange({
              type,
              default: null,
              nullable: type === "identity" ? false : column.nullable,
            });
          }}
          value={column.type}
        >
          <SelectTrigger
            aria-label="Type"
            className={cn(DASH_FIELD, "w-full font-geist-mono")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={DASH_MENU}>
            {DATABASE_COLUMN_TYPES.map((type) => (
              <SelectItem
                className={cn(DASH_MENU_ITEM, "font-geist-mono")}
                key={type}
                value={type}
              >
                {TYPE_LABELS[type]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {onRemove ? (
          <Button
            aria-label="Remove column"
            onClick={onRemove}
            size="icon-sm"
            type="button"
            variant="quiet"
          >
            <Trash2 />
          </Button>
        ) : (
          <span className="w-8" />
        )}
      </div>
      {column.type === "identity" ? null : (
        <div className="grid gap-1.5">
          <Input
            aria-label="Default value"
            className={cn(DASH_FIELD, "font-geist-mono")}
            onChange={(event) =>
              onChange({ default: event.target.value || null })
            }
            placeholder="Default value (optional)"
            spellCheck={false}
            value={column.default ?? ""}
          />
          {suggestions.length ? (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((value) => (
                <button
                  className={cn(
                    "rounded-full border border-hairline px-2 py-0.5 font-geist-mono text-[11px] text-muted-foreground hover:text-foreground",
                    column.default === value &&
                      "border-primary/50 text-primary",
                  )}
                  key={value}
                  onClick={() => onChange({ default: value })}
                  type="button"
                >
                  {value}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap gap-4 text-[12px] text-muted-foreground">
        {single ? null : (
          <label
            className="flex items-center gap-1.5"
            htmlFor={`column-${column.id}-primary`}
          >
            <Checkbox
              id={`column-${column.id}-primary`}
              checked={column.primary}
              onCheckedChange={(value) =>
                onChange({
                  primary: value === true,
                  nullable: value === true ? false : column.nullable,
                })
              }
            />
            Primary key
          </label>
        )}
        <label
          className="flex items-center gap-1.5"
          htmlFor={`column-${column.id}-required`}
        >
          <Checkbox
            id={`column-${column.id}-required`}
            checked={!column.nullable}
            disabled={column.primary || column.type === "identity"}
            onCheckedChange={(value) => onChange({ nullable: value !== true })}
          />
          Required
        </label>
        <label
          className="flex items-center gap-1.5"
          htmlFor={`column-${column.id}-unique`}
        >
          <Checkbox
            id={`column-${column.id}-unique`}
            checked={column.unique}
            disabled={column.primary}
            onCheckedChange={(value) => onChange({ unique: value === true })}
          />
          Unique
        </label>
      </div>
    </div>
  );
}

/**
 * Create a table (name and columns, starting from an id and created_at), or
 * add one column to an existing table.
 */
export function TableSheet({
  open,
  onOpenChange,
  addingTo,
  schema,
  onCreateTable,
  onAddColumn,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The table a column is being added to; null to create a table. */
  addingTo: string | null;
  schema: string;
  onCreateTable: (name: string, columns: DatabaseNewColumn[]) => Promise<void>;
  onAddColumn: (column: DatabaseNewColumn) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [columns, setColumns] = useState<Draft[]>(STARTER);
  const [busy, setBusy] = useState(false);
  const single = addingTo !== null;

  useEffect(() => {
    if (!open) return;
    setName("");
    setColumns(single ? [draft({})] : STARTER());
  }, [open, single]);

  const nameBad = !single && name !== "" && !NAME.test(name);
  const ready =
    (single || NAME.test(name)) &&
    columns.length > 0 &&
    columns.every((column) => NAME.test(column.name));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      const clean = columns.map(({ id: _id, ...column }) => column);
      if (single) {
        const [column] = clean;
        if (column) await onAddColumn(column);
      } else {
        await onCreateTable(name, clean);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="dashboard-surface w-full border-hairline bg-ink font-hanken sm:max-w-xl"
        side="right"
      >
        <form className="flex h-full min-h-0 flex-col" onSubmit={submit}>
          <SheetHeader className="border-b border-hairline">
            <SheetTitle>
              {single ? `Add a column to ${addingTo}` : "New table"}
            </SheetTitle>
            <SheetDescription className="text-[12.5px]">
              {single
                ? "Existing rows get the default, or NULL if there isn't one."
                : `Created in the ${schema} schema. Every table should have a primary key so its rows can be edited.`}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
            {single ? null : (
              <div className="grid gap-2">
                <Label className="text-xs" htmlFor="new-table-name">
                  Name
                </Label>
                <Input
                  aria-invalid={nameBad}
                  autoComplete="off"
                  className={cn(DASH_FIELD, "font-geist-mono")}
                  id="new-table-name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder="todos"
                  spellCheck={false}
                  value={name}
                />
                {nameBad ? (
                  <p className="text-[12px] text-destructive">
                    Letters, numbers and underscores, not starting with a
                    number.
                  </p>
                ) : null}
              </div>
            )}
            <div className="grid gap-2">
              {single ? null : <Label className="text-xs">Columns</Label>}
              {columns.map((column) => (
                <ColumnRow
                  column={column}
                  key={column.id}
                  onChange={(next) =>
                    setColumns((current) =>
                      current.map((item) =>
                        item.id === column.id ? { ...item, ...next } : item,
                      ),
                    )
                  }
                  onRemove={
                    single || columns.length === 1
                      ? null
                      : () =>
                          setColumns((current) =>
                            current.filter((item) => item.id !== column.id),
                          )
                  }
                  single={single}
                />
              ))}
              {single ? null : (
                <Button
                  className="w-fit"
                  onClick={() =>
                    setColumns((current) => [...current, draft({})])
                  }
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  <Plus />
                  Add column
                </Button>
              )}
            </div>
          </div>
          <SheetFooter className="flex-row justify-end border-t border-hairline">
            <Button
              disabled={busy}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="quiet"
            >
              Cancel
            </Button>
            <Button
              disabled={busy || !ready}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy ? "Saving…" : single ? "Add column" : "Create table"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
