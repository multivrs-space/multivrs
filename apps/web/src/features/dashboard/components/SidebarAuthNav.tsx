"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { LiveFingerprint } from "@/components/icons/animated";
import {
  ContextNavGroup,
  ContextNavHeader,
  ContextNavItem,
  ContextNavList,
} from "@/features/dashboard/components/shell/ContextNav";
import { AUTH_NAVIGATION } from "@/features/dashboard/constants/auth-navigation";
import { useDashboardScope } from "@/features/dashboard/lib/useDashboardScope";

/** An open Auth app's pages in the side panel; Back returns to the list. */
export function SidebarAuthNav({
  onLinkClick,
  onBack,
}: {
  onLinkClick?: () => void;
  onBack?: () => void;
} = {}) {
  const { username, scope } = useDashboardScope();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const appsHref = `/${username}/${scope}/auth`;
  const openId = pathname.match(/\/auth\/([^/?#]+)/)?.[1] ?? null;
  const activeView = searchParams.get("view") ?? "overview";
  const href = `${appsHref}/${openId}`;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <ContextNavHeader
        backHref={appsHref}
        icon={LiveFingerprint}
        onBack={onBack}
        title="Auth"
      />
      <ContextNavList>
        {openId
          ? AUTH_NAVIGATION.map((item) =>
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
