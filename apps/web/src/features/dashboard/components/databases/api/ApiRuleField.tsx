"use client";

import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type {
  ApiAction,
  ApiRule,
  ApiTable,
} from "@/features/dashboard/types/database-api.types";
import { ACTION_LABELS, likelyOwner, WHO_LABELS } from "./api-rules";

/** What a collection offers: its rules can't be SQL. */
const { custom: _, ...DOCUMENT_LABELS } = WHO_LABELS;

/** One thing people can do with rows or documents, and who may. */
export function ApiRuleField({
  action,
  onChange,
  rule,
  table,
}: {
  action: ApiAction;
  onChange: (rule: ApiRule) => void;
  rule: ApiRule;
  /** Left out for a collection, whose fields can be anything. */
  table?: ApiTable;
}) {
  function choose(who: ApiRule["who"]) {
    if (who === "owner") {
      const column = table
        ? (likelyOwner(table) ?? table.columns[0]?.name ?? "")
        : "user_id";
      onChange({ who, column });
    } else if (who === "custom") onChange({ who, sql: "" });
    else onChange({ who });
  }

  return (
    <div className="grid gap-2 sm:grid-cols-[5rem_1fr_1fr] sm:items-center">
      <p className="text-[13px] font-medium">{ACTION_LABELS[action]}</p>
      <Choice
        label={`Who may ${ACTION_LABELS[action].toLowerCase()}`}
        onChange={(who) => choose(who as ApiRule["who"])}
        options={table ? WHO_LABELS : DOCUMENT_LABELS}
        value={rule.who}
      />
      {rule.who === "owner" && !table ? (
        <Input
          aria-label="Field with the owner's id"
          className={`${DASH_FIELD} font-geist-mono`}
          onChange={(event) =>
            onChange({ who: "owner", column: event.target.value })
          }
          placeholder="user_id"
          spellCheck={false}
          value={rule.column}
        />
      ) : rule.who === "owner" && table ? (
        <Choice
          label="Column with the owner's id"
          mono
          onChange={(column) => onChange({ who: "owner", column })}
          options={Object.fromEntries(
            table.columns.map(({ name }) => [name, name]),
          )}
          value={rule.column}
        />
      ) : rule.who === "custom" ? (
        <Textarea
          aria-label="Condition in SQL"
          className={`${DASH_FIELD} h-auto min-h-16 font-geist-mono text-[12.5px] sm:col-span-3`}
          onChange={(event) =>
            onChange({ who: "custom", sql: event.target.value })
          }
          placeholder="published OR author_id = multivrs.user_id()"
          spellCheck={false}
          value={rule.sql}
        />
      ) : null}
    </div>
  );
}

function Choice({
  label,
  mono = false,
  onChange,
  options,
  value,
}: {
  label: string;
  mono?: boolean;
  onChange: (value: string) => void;
  options: Record<string, string>;
  value: string;
}) {
  return (
    <Select onValueChange={(next) => next && onChange(next)} value={value}>
      <SelectTrigger
        aria-label={label}
        className={`${DASH_FIELD} w-full ${mono ? "font-geist-mono" : ""}`}
      >
        <SelectValue>{options[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent className={DASH_MENU}>
        {Object.entries(options).map(([key, text]) => (
          <SelectItem className={DASH_MENU_ITEM} key={key} value={key}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
