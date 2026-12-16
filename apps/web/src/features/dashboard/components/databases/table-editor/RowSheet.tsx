"use client";

import { KeyRound, Link2 } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import type {
  DatabaseCell,
  DatabaseRowValues,
  DatabaseTableColumn,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";
import { isBool, isJson, prettyJson, textOf } from "./api";

interface Field {
  value: string;
  isNull: boolean;
  touched: boolean;
}

function fieldsOf(
  columns: DatabaseTableColumn[],
  row: DatabaseCell[] | null,
): Record<string, Field> {
  return Object.fromEntries(
    columns.map((column, index) => {
      const text = row ? textOf(row[index] ?? null) : null;
      return [
        column.name,
        {
          value: isJson(column.type) ? prettyJson(text) : (text ?? ""),
          isNull: row !== null && text === null,
          touched: false,
        },
      ];
    }),
  );
}

/**
 * Every column of one row in a side panel: add a new row (columns left
 * alone get their defaults) or change one (only what you touch is sent).
 */
export function RowSheet({
  open,
  onOpenChange,
  table,
  columns,
  row,
  editable,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: string;
  columns: DatabaseTableColumn[];
  /** The row to change; null to add one. */
  row: DatabaseCell[] | null;
  editable: boolean;
  onSave: (values: DatabaseRowValues) => Promise<void>;
}) {
  const [fields, setFields] = useState(() => fieldsOf(columns, row));
  const [busy, setBusy] = useState(false);
  const adding = row === null;

  useEffect(() => {
    if (open) setFields(fieldsOf(columns, row));
  }, [open, columns, row]);

  function change(name: string, next: Partial<Field>) {
    setFields((current) => {
      const field = current[name] ?? {
        value: "",
        isNull: false,
        touched: false,
      };
      return { ...current, [name]: { ...field, ...next, touched: true } };
    });
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values: DatabaseRowValues = {};
    for (const column of columns) {
      const field = fields[column.name];
      if (!field?.touched || column.generated) continue;
      let value: string | null = field.isNull ? null : field.value;
      if (value !== null && isJson(column.type) && value.trim()) {
        try {
          value = JSON.stringify(JSON.parse(value));
        } catch {
          toast.error(`${column.name} isn't valid JSON`);
          return;
        }
      }
      values[column.name] = value;
    }
    if (!adding && !Object.keys(values).length) {
      onOpenChange(false);
      return;
    }
    setBusy(true);
    try {
      await onSave(values);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That didn't save");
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
              {adding ? `Add a row to ${table}` : editable ? `Edit row` : "Row"}
            </SheetTitle>
            <SheetDescription className="text-[12.5px]">
              {adding
                ? "Columns you leave alone get their default."
                : editable
                  ? "Only the columns you change are saved."
                  : "This table can't be changed here: it has no primary key, or you can only view it."}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
            {columns.map((column) => {
              const field = fields[column.name] ?? {
                value: "",
                isNull: false,
                touched: false,
              };
              const locked = !editable || column.generated;
              const id = `row-field-${column.name}`;
              const placeholder =
                adding && column.default
                  ? `Default: ${column.default}`
                  : column.generated
                    ? "Filled in by Postgres"
                    : column.nullable
                      ? "NULL"
                      : "";
              return (
                <div className="grid gap-1.5" key={column.name}>
                  <div className="flex items-center gap-2">
                    <Label
                      className="flex items-center gap-1.5 font-geist-mono text-[12.5px]"
                      htmlFor={id}
                    >
                      {column.primary ? (
                        <KeyRound className="size-3 text-amber-600 dark:text-amber-300" />
                      ) : column.references ? (
                        <Link2 className="size-3 text-primary" />
                      ) : null}
                      {column.name}
                    </Label>
                    <span className="font-geist-mono text-[11px] text-muted-foreground">
                      {column.type}
                      {column.nullable ? "" : " · required"}
                    </span>
                    {column.nullable && !locked ? (
                      <label
                        className="ml-auto flex items-center gap-1.5 text-[11.5px] text-muted-foreground"
                        htmlFor={`${id}-null`}
                      >
                        <Checkbox
                          checked={field.isNull}
                          id={`${id}-null`}
                          onCheckedChange={(value) =>
                            change(column.name, { isNull: value === true })
                          }
                        />
                        NULL
                      </label>
                    ) : null}
                  </div>
                  {column.references ? (
                    <p className="text-[11.5px] text-muted-foreground">
                      Points at {column.references.table}.
                      {column.references.column}
                    </p>
                  ) : null}
                  {column.enumValues || isBool(column.type) ? (
                    <Select
                      disabled={locked || field.isNull}
                      onValueChange={(value) =>
                        change(column.name, {
                          value: value ?? "",
                          isNull: false,
                        })
                      }
                      value={field.isNull ? "" : field.value}
                    >
                      <SelectTrigger
                        aria-label={column.name}
                        className={cn(DASH_FIELD, "w-full font-geist-mono")}
                        id={id}
                      >
                        <SelectValue placeholder={placeholder || "Pick one"} />
                      </SelectTrigger>
                      <SelectContent className={DASH_MENU}>
                        {(column.enumValues ?? ["true", "false"]).map(
                          (option) => (
                            <SelectItem
                              className={DASH_MENU_ITEM}
                              key={option}
                              value={option}
                            >
                              {option}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  ) : isJson(column.type) || column.type === "text" ? (
                    <Textarea
                      className={cn(
                        DASH_FIELD,
                        "h-auto min-h-20 py-2 font-geist-mono",
                        isJson(column.type) && "min-h-36",
                      )}
                      disabled={locked || field.isNull}
                      id={id}
                      onChange={(event) =>
                        change(column.name, {
                          value: event.target.value,
                          isNull: false,
                        })
                      }
                      placeholder={placeholder}
                      spellCheck={false}
                      value={field.isNull ? "" : field.value}
                    />
                  ) : (
                    <Input
                      className={cn(DASH_FIELD, "font-geist-mono")}
                      disabled={locked || field.isNull}
                      id={id}
                      onChange={(event) =>
                        change(column.name, {
                          value: event.target.value,
                          isNull: false,
                        })
                      }
                      placeholder={placeholder}
                      spellCheck={false}
                      value={field.isNull ? "" : field.value}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <SheetFooter className="flex-row justify-end border-t border-hairline">
            <Button
              disabled={busy}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="quiet"
            >
              {editable ? "Cancel" : "Close"}
            </Button>
            {editable ? (
              <Button disabled={busy} size="sm" type="submit" variant="hero">
                {busy ? "Saving…" : adding ? "Add row" : "Save changes"}
              </Button>
            ) : null}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
