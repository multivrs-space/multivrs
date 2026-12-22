"use client";

import { DASH_FIELD } from "@/components/dashboard/menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** A labelled field in one of Auth's dialogs. */
export function AuthField({
  id,
  label,
  hint,
  value,
  onChange,
  mono = false,
  lines,
  optional = false,
  ...input
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  /** For addresses, IDs and keys. */
  mono?: boolean;
  /** Taller than one line. */
  lines?: number;
  optional?: boolean;
} & Pick<
  React.ComponentProps<"input">,
  "maxLength" | "placeholder" | "required" | "type"
>) {
  const shared = {
    "aria-describedby": hint ? `${id}-hint` : undefined,
    autoComplete: "off",
    className: cn(DASH_FIELD, mono && "font-geist-mono", lines && "h-auto"),
    id,
    onChange: (event: { target: { value: string } }) =>
      onChange(event.target.value),
    spellCheck: !mono,
    value,
  };
  return (
    <div className="grid gap-2">
      <Label className="text-xs" htmlFor={id}>
        {label}
        {optional ? (
          <span className="ml-1.5 font-normal text-muted-foreground">
            Optional
          </span>
        ) : null}
      </Label>
      {lines ? (
        <Textarea
          {...shared}
          maxLength={input.maxLength}
          placeholder={input.placeholder}
          required={input.required}
          rows={lines}
        />
      ) : (
        <Input {...shared} {...input} />
      )}
      {hint ? (
        <p className="text-[12px] text-muted-foreground" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
