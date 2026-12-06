import type { FrameworkId } from "@multivrs/config";
import { StackGlyph } from "@/features/dashboard/components/StackGlyph";
import { FRAMEWORK_LABELS } from "@/features/dashboard/constants/framework-labels";
import { cn } from "@/lib/utils";

/** A framework's mark at text size, in the dashboard's icon style. */
export function FrameworkLogo({
  framework,
  className,
}: {
  framework: FrameworkId;
  className?: string;
}) {
  return (
    <StackGlyph
      className={cn("size-4 text-foreground/80", className)}
      framework={framework}
      name={FRAMEWORK_LABELS[framework]}
    />
  );
}
