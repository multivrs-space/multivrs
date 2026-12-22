"use client";

import { DASH_FIELD } from "@/components/dashboard/menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Empty, or an address that starts with https://. */
export function addressOk(address: string): boolean {
  return !address.trim() || /^https:\/\/\S+\.\S+/.test(address.trim());
}

/** An optional web address, with what it's for or what's wrong with it. */
export function AddressField({
  id,
  label,
  hint,
  ok,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  hint: string;
  ok: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <div className="grid gap-2">
      <Label className="text-xs" htmlFor={id}>
        {label}
      </Label>
      <Input
        aria-describedby={`${id}-hint`}
        aria-invalid={!ok}
        autoComplete="off"
        className={DASH_FIELD}
        id={id}
        inputMode="url"
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
      <p
        className={
          ok
            ? "text-[12px] text-muted-foreground"
            : "text-[12px] text-destructive"
        }
        id={`${id}-hint`}
      >
        {ok ? hint : "Use an address that starts with https://."}
      </p>
    </div>
  );
}
