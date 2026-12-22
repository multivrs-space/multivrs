"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * Asks before anything is linked to a project. Neither answer is picked for
 * them. In a plain form it's the `connect` field: "yes" or "no".
 */
export function ConnectChoice({
  description,
  onChange,
  project,
  value,
}: {
  /** What connecting would do. */
  description: string;
  onChange?: (connect: boolean) => void;
  /** Its name, when it's known. */
  project?: string;
  /** Left out, the form keeps the answer. */
  value?: boolean | null;
}) {
  const id = useId();
  return (
    <fieldset className="grid gap-3 rounded-tile border border-border/60 p-3.5">
      <legend className="sr-only">Connect it to the project?</legend>
      <div aria-hidden>
        <p className="text-[13px] font-medium">
          Connect it to {project ?? "the project"}?
        </p>
      </div>
      <p className="-mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {description}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {[
          { answer: true, label: "Yes, connect it" },
          { answer: false, label: "No, just put it there" },
        ].map(({ answer, label }) => (
          <label
            className={cn(
              "flex cursor-pointer items-center gap-2.5 rounded-tile border border-border/60 px-3 py-2.5 text-[13px]",
              "transition-colors hover:bg-foreground/[0.03] has-checked:border-primary/60 has-checked:bg-primary/10",
              "has-focus-visible:ring-2 has-focus-visible:ring-ring",
            )}
            htmlFor={`${id}-${answer}`}
            key={label}
          >
            <input
              checked={value === undefined ? undefined : value === answer}
              className="accent-primary"
              id={`${id}-${answer}`}
              name={value === undefined ? "connect" : `${id}-connect`}
              onChange={() => onChange?.(answer)}
              required
              type="radio"
              value={answer ? "yes" : "no"}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
