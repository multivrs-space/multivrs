import type { FrameworkId } from "@multivrs/config";
import { StackGlyph } from "@/features/dashboard/components/StackGlyph";
import { FRAMEWORK_LABELS } from "@/features/dashboard/constants/framework-labels";
import { cn } from "@/lib/utils";

/** Framework mark when detected, else the language's, else the initial. */
export function RepositoryIcon({
  className,
  framework,
  language,
  name,
  round = false,
  size = "md",
}: {
  className?: string;
  framework: FrameworkId | null | undefined;
  language: string | null;
  name: string;
  /** A circle, as in repository lists, rather than a tile. */
  round?: boolean;
  /** `lg` for page heroes, `sm` for overlapping stacks. */
  size?: "sm" | "md" | "lg";
}) {
  const label = framework ? FRAMEWORK_LABELS[framework] : (language ?? name);
  return (
    <span
      title={label}
      className={cn(
        "grid shrink-0 place-items-center text-foreground/85",
        size === "lg"
          ? "surface-raised size-12 rounded-tile [&_svg]:size-6"
          : size === "sm"
            ? "surface-inset size-6 rounded-[7px] [&_svg]:size-3.5"
            : "surface-inset size-8 rounded-[9px] [&_svg]:size-[17px]",
        round && "rounded-full",
        className,
      )}
    >
      <StackGlyph framework={framework} language={language} name={name} />
    </span>
  );
}
