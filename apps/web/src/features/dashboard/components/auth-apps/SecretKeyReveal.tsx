"use client";

import { CopyButton } from "@/components/CopyButton";

/** The one time a secret key is shown. */
export function SecretKeyReveal({ value }: { value: string }) {
  return (
    <div className="flex min-w-0 items-start rounded-tile border border-border/60 bg-foreground/[0.02]">
      <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all p-3.5 font-geist-mono text-[12px] leading-relaxed">
        {value}
      </pre>
      <CopyButton className="m-2 shrink-0" text={value} />
    </div>
  );
}
