import { CopyButton } from "@/components/CopyButton";
import { cn } from "@/lib/utils";

/** A piece of code to copy, under the file it belongs in. */
export function CodeBlock({
  className,
  code,
  file,
}: {
  className?: string;
  code: string;
  file: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-tile border border-border/60 bg-foreground/[0.02]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3 border-b border-border/60 py-1 pr-1.5 pl-3.5">
        <p className="truncate font-geist-mono text-[11.5px] text-muted-foreground">
          {file}
        </p>
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-3.5 font-geist-mono text-[12px] leading-relaxed">
        {code}
      </pre>
    </div>
  );
}
