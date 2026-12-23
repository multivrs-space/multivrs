"use client";

import { LiveDatabase } from "@/components/icons/animated";
import {
  ContextNavHeader,
  ContextNavItem,
  ContextNavList,
} from "@/features/dashboard/components/shell/ContextNav";
import {
  DATABASE_AREA_NAME,
  DATABASE_AREA_NAVIGATION,
} from "@/features/dashboard/constants/database-area";
import { buildNavHref } from "@/features/dashboard/constants/navigation";
import { useDashboardScope } from "@/features/dashboard/lib/useDashboardScope";

/** Databases, Storage and Realtime of a project, or of all of them. */
export function SidebarDatabaseAreaNav({
  onLinkClick,
  onBack,
}: {
  onLinkClick?: () => void;
  onBack?: () => void;
} = {}) {
  const { username, scope, activeSlug } = useDashboardScope();
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ContextNavHeader
        backHref={buildNavHref(username, scope, "")}
        icon={LiveDatabase}
        onBack={onBack}
        title={DATABASE_AREA_NAME}
      />
      <ContextNavList>
        {DATABASE_AREA_NAVIGATION.map((item) => (
          <ContextNavItem
            active={activeSlug === item.slug}
            href={buildNavHref(username, scope, item.slug)}
            icon={item.icon}
            key={item.slug}
            label={item.label}
            onClick={() => onLinkClick?.()}
          />
        ))}
      </ContextNavList>
    </div>
  );
}
