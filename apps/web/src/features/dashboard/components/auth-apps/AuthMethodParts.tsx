import type { ReactNode } from "react";
import type { AnimatedIcon } from "@/components/icons/animated";
import {
  SettingsCard,
  SettingsCardBody,
} from "@/features/dashboard/components/settings/SettingsCard";
import { cn } from "@/lib/utils";

/** One kind of sign-in: its switch, and the settings that belong to it. */
export function MethodGroup({
  id,
  icon,
  title,
  description,
  aside,
  choice,
  children,
}: {
  id: string;
  icon: AnimatedIcon;
  title: string;
  description: string;
  aside?: ReactNode;
  /** A control too wide to sit beside the title. */
  choice?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <SettingsCard id={id}>
      <SettingsCardBody
        aside={aside}
        description={description}
        icon={icon}
        title={title}
      >
        {choice}
      </SettingsCardBody>
      {children ? (
        <ul className="divide-y divide-hairline border-t border-hairline bg-foreground/[0.015]">
          {children}
        </ul>
      ) : null}
    </SettingsCard>
  );
}

export function MethodRow({
  mark,
  title,
  badge,
  description,
  control,
  nested = false,
}: {
  mark?: ReactNode;
  title: string;
  badge?: ReactNode;
  description: ReactNode;
  control: ReactNode;
  /** Belongs to the row above it. */
  nested?: boolean;
}) {
  return (
    <li
      className={cn(
        "flex items-center gap-4 px-5 py-4 sm:pr-6",
        nested ? "pl-9 sm:pl-24" : "sm:pl-18",
      )}
    >
      {mark ? (
        <span className="surface-raised grid size-9 shrink-0 place-items-center rounded-tile">
          {mark}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
          {title}
          {badge}
        </p>
        <p className="mt-0.5 max-w-xl text-[12.5px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">{control}</div>
    </li>
  );
}
