"use client";

import { useId } from "react";
import {
  AUTH_LAYOUTS,
  type AuthLayout,
} from "@/features/dashboard/types/auth-app.types";
import { cn } from "@/lib/utils";

type Drawn = AuthLayout | "none";

const LAYOUTS: Record<Drawn, { label: string; hint: string }> = {
  none: { label: "Form only", hint: "On a page you design" },
  centered: { label: "Centered", hint: "The form on a quiet page" },
  split: { label: "Split", hint: "Artwork beside the form" },
  cover: { label: "Cover", hint: "Artwork behind the form" },
};

/** Pick how the sign-in pages are laid out, from small drawings of each. */
export function AuthLayoutPicker({
  value,
  onChange,
  onNone,
  color,
}: {
  value: AuthLayout | "none";
  onChange: (layout: AuthLayout) => void;
  /** Offers only the form too, for a page of their own. */
  onNone?: () => void;
  color: string;
}) {
  const name = useId();
  const layouts: Drawn[] = onNone
    ? ["none", ...AUTH_LAYOUTS]
    : [...AUTH_LAYOUTS];
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-xs font-medium">Layout</legend>
      <div
        className={cn(
          "grid gap-2.5",
          onNone ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3",
        )}
      >
        {layouts.map((layout) => (
          <label className="group cursor-pointer" key={layout}>
            <input
              checked={value === layout}
              className="peer sr-only"
              name={name}
              onChange={() =>
                layout === "none" ? onNone?.() : onChange(layout)
              }
              type="radio"
              value={layout}
            />
            <span className="block overflow-hidden rounded-control border border-hairline transition-colors group-hover:border-foreground/25 peer-checked:border-foreground peer-checked:ring-1 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
              <Drawing color={color} layout={layout} />
            </span>
            <span className="mt-2 block text-[12.5px] font-medium">
              {LAYOUTS[layout].label}
            </span>
            <span className="block text-[11.5px] leading-snug text-muted-foreground">
              {LAYOUTS[layout].hint}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Drawing({ layout, color }: { layout: Drawn; color: string }) {
  const form = (
    <span className="grid w-9 gap-1">
      <span className="h-1 w-5 rounded-full bg-foreground/45" />
      <span className="h-1.5 rounded-[2px] bg-foreground/12" />
      <span className="h-1.5 rounded-[2px]" style={{ background: color }} />
    </span>
  );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid aspect-[16/10] place-items-center bg-muted",
        layout === "split" && "grid-cols-2",
        layout === "none" && "bg-transparent",
      )}
      style={layout === "cover" ? { background: color } : undefined}
    >
      {layout === "split" ? (
        <span
          className="m-1 self-stretch justify-self-stretch rounded-[4px]"
          style={{ background: color }}
        />
      ) : null}
      {layout === "cover" ? (
        <span className="rounded-[5px] bg-background p-2">{form}</span>
      ) : (
        form
      )}
    </span>
  );
}
