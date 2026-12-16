"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { LiveDatabase } from "@/components/icons/animated";
import {
  ContextNavGroup,
  ContextNavHeader,
  ContextNavItem,
  ContextNavList,
} from "@/features/dashboard/components/shell/ContextNav";
import { DATABASE_NAVIGATION } from "@/features/dashboard/constants/database-navigation";
import { useDashboardScope } from "@/features/dashboard/lib/useDashboardScope";

/** The id after /databases/ in the current path, if any. */
export function databaseIdFromPath(pathname: string): string | null {
  return pathname.match(/\/databases\/([^/?#]+)/)?.[1] ?? null;
}

/**
 * An open database's pages in the side panel (Overview, Tables, SQL, Metrics,
 * Logs, Backups, Settings). The list of databases has no panel; Back returns
 * to it. Which database is open shows on the page itself.
 */
export function SidebarDatabaseNav({
  onLinkClick,
  onBack,
}: {
  onLinkClick?: () => void;
  onBack?: () => void;
} = {}) {
  const { username, scope } = useDashboardScope();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const databasesHref = `/${username}/${scope}/databases`;
  const openId = databaseIdFromPath(pathname);
  const activeView = searchParams.get("view") ?? "overview";
  const href = `${databasesHref}/${openId}`;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ContextNavHeader
        backHref={databasesHref}
        icon={LiveDatabase}
        onBack={onBack}
        title="Database"
      />
      <ContextNavList>
        {openId
          ? DATABASE_NAVIGATION.map((item) =>
              "divider" in item ? (
                <ContextNavGroup key={item.divider} label={item.divider} />
              ) : (
                <ContextNavItem
                  active={activeView === item.view}
                  href={
                    item.view === "overview"
                      ? href
                      : `${href}?view=${item.view}`
                  }
                  icon={item.icon}
                  key={item.view}
                  label={item.label}
                  onClick={() => onLinkClick?.()}
                />
              ),
            )
          : null}
      </ContextNavList>
    </div>
  );
}
