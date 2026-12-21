"use client";

import { BookOpen, ChevronRight, Code2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { MultivrsMark } from "@/components/brand/Logo";
import { docsIcon } from "../docs-icons";
import { splitDocsSdk } from "../sdks";
import type { DocCategory, DocsBadge, DocsSection } from "../types";
import { useDocsHref, useDocsSdk } from "./DocsSdkContext";
import { DocsSdkSwitcher } from "./DocsSdkSwitcher";

const SECTIONS: { id: DocsSection; label: string; icon: typeof BookOpen }[] = [
  { id: "guides", label: "Guides", icon: BookOpen },
  { id: "reference", label: "Reference", icon: Code2 },
];

interface DocsSidebarProps {
  categories: DocCategory[];
  currentFramework?: string;
  onFrameworkChange?: (framework: string) => void;
  showMobileHeader?: boolean;
}

export function DocsSidebar({
  categories,
  showMobileHeader = false,
}: DocsSidebarProps) {
  // Which page is open, whichever SDK's version of it is shown.
  const pathname = splitDocsSdk(usePathname() ?? "").path;
  const docsHref = useDocsHref();
  const [sdk] = useDocsSdk();
  const [filterText, setFilterText] = useState("");
  // All accordion items are closed by default
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>(
    {},
  );
  const inputRef = useRef<HTMLInputElement>(null);

  // Keyboard shortcut: Press '/' to focus filter
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !["INPUT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const toggleExpand = (itemId: string, open: boolean) => {
    setExpandedItems((prev) => ({ ...prev, [itemId]: !open }));
  };

  // The tab holding the page being read, unless the reader picked the other
  // one on this page.
  const pathSection = useMemo<DocsSection>(() => {
    // The longest matching address wins, so /docs/auth/reference/client
    // belongs to auth/reference rather than to auth.
    let best: { length: number; section: DocsSection } | undefined;
    for (const category of categories) {
      for (const item of category.items) {
        const hrefs = [item.href, ...(item.children ?? []).map((c) => c.href)];
        for (const href of hrefs) {
          const matches = pathname === href || pathname.startsWith(`${href}/`);
          if (matches && href.length > (best?.length ?? 0)) {
            best = { length: href.length, section: item.section };
          }
        }
      }
    }
    return best?.section ?? "guides";
  }, [categories, pathname]);
  const [picked, setPicked] = useState<{
    section: DocsSection;
    path: string;
  }>();
  const section = picked?.path === pathname ? picked.section : pathSection;

  // Pages written for some SDKs only are listed when one of them is picked.
  // A page left with no sub-pages for this SDK becomes a plain link.
  const sectionCategories = useMemo(() => {
    const forSdk = (page: { sdks?: string[] }) =>
      !page.sdks || page.sdks.includes(sdk);
    return categories
      .map((cat) => ({
        ...cat,
        items: cat.items
          .filter((item) => item.section === section && forSdk(item))
          .map((item) => {
            const children = item.children?.filter(forSdk);
            return {
              ...item,
              children: children?.length ? children : undefined,
            };
          }),
      }))
      .filter((cat) => cat.items.length > 0);
  }, [categories, section, sdk]);

  // Filter categories and items dynamically
  const filteredCategories = useMemo(() => {
    if (!filterText.trim()) return sectionCategories;
    const q = filterText.toLowerCase();

    return sectionCategories
      .map((cat) => {
        const matchesCategory = cat.title.toLowerCase().includes(q);
        const matchingItems = cat.items.filter((item) => {
          const itemMatch =
            item.title.toLowerCase().includes(q) ||
            item.slug.toLowerCase().includes(q) ||
            item.summary?.toLowerCase().includes(q);
          const childMatch = item.children?.some(
            (c) =>
              c.title.toLowerCase().includes(q) ||
              c.slug.toLowerCase().includes(q),
          );
          return itemMatch || childMatch;
        });

        if (matchesCategory) return cat;
        return { ...cat, items: matchingItems };
      })
      .filter((cat) => cat.items.length > 0);
  }, [sectionCategories, filterText]);

  // Only render badge if it's "Coming soon", fully rounded
  const renderBadge = (badge?: DocsBadge) => {
    if (!badge || (badge !== "Coming soon" && badge !== ("Soon" as any)))
      return null;
    return (
      <span className="ml-auto inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-muted text-foreground border border-border/60 shrink-0">
        Coming soon
      </span>
    );
  };

  const isItemActive = (href: string) => {
    if (href === "/docs") {
      return pathname === "/docs" || pathname === "/docs/";
    }
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  return (
    <aside className="w-72 lg:w-80 xl:w-[320px] shrink-0 border-r border-border bg-card h-[calc(100vh-4rem)] sticky top-16 overflow-y-auto px-4 py-4 flex flex-col select-none scrollbar-thin">
      {/* Mobile-only header lockup */}
      {showMobileHeader && (
        <div className="flex items-center gap-3 pb-4 mb-3 border-b border-border">
          <div className="flex items-center justify-center text-foreground">
            <MultivrsMark className="size-7 text-foreground" />
          </div>
          <span className="font-clash text-lg font-bold tracking-wider text-foreground">
            MULTIVRS
          </span>
          <span className="px-2.5 py-0.5 rounded-md border border-border bg-muted/90 text-foreground text-[11px] font-mono font-semibold tracking-wider">
            DOCS
          </span>
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3">
        <DocsSdkSwitcher />
        <div
          className="flex flex-col gap-0.5"
          role="tablist"
          aria-label="Docs section"
        >
          {SECTIONS.map(({ id, label, icon: Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPicked({ section: id, path: pathname })}
                className={`flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-[13.5px] font-medium transition-colors ${
                  active
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Icon className="size-4 shrink-0" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cloudflare-style "Filter sidebar /" search input */}
      <div className="relative mb-4">
        <input
          ref={inputRef}
          type="text"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter sidebar"
          className="w-full bg-muted text-foreground placeholder:text-muted-foreground text-sm rounded-lg pl-3.5 pr-9 py-2.5 border border-border focus:outline-none focus:border-ring transition-colors"
        />
        <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none rounded bg-background border border-border text-muted-foreground font-mono text-[11px] px-2 py-0.5 leading-none">
          /
        </div>
      </div>

      {/* Sections and Navigation items */}
      <div className="flex flex-col gap-6 pb-12">
        {filteredCategories.map((category) => (
          <div key={category.id} className="flex flex-col gap-1">
            {/* Section Header: grouping with opacity as requested */}
            <div className="px-3 pt-3 pb-1.5 text-xs font-bold tracking-wider text-muted-foreground uppercase">
              {category.title}
            </div>

            {/* Section Items: pure text-foreground, no opacity */}
            <div className="flex flex-col gap-0.5">
              {category.items.map((item) => {
                const hasChildren = Boolean(
                  item.children && item.children.length > 0,
                );
                const active = !hasChildren && isItemActive(item.href);
                const hasActiveChild =
                  hasChildren &&
                  (pathname === item.href ||
                    item.children?.some((c) => isItemActive(c.href)));
                // Open by default when the page being read is inside it.
                const isExpanded =
                  expandedItems[item.id] ?? Boolean(hasActiveChild);
                const IconComponent = docsIcon(item.icon);

                return (
                  <div key={item.id} className="flex flex-col">
                    {hasChildren ? (
                      /* Accordion Item: Clicking ONLY toggles open/close. Does NOT navigate to a page! */
                      <button
                        type="button"
                        onClick={() => toggleExpand(item.id, isExpanded)}
                        className={`group w-full flex items-center justify-between rounded-md px-3 py-2 text-[13.5px] transition-colors cursor-pointer text-left ${
                          hasActiveChild || isExpanded
                            ? "bg-muted text-foreground font-medium"
                            : "text-foreground hover:bg-muted"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {item.prefix && (
                            <span className="font-mono font-bold text-foreground text-sm shrink-0">
                              {item.prefix}
                            </span>
                          )}

                          {IconComponent && !item.prefix && (
                            <IconComponent className="size-4 shrink-0 text-foreground" />
                          )}

                          {/* Pure text-foreground with zero opacity */}
                          <span className="truncate text-foreground font-medium">
                            {item.title}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.badge && renderBadge(item.badge)}
                          <ChevronRight
                            className={`size-4 text-muted-foreground group-hover:text-foreground transition-transform duration-150 ${
                              isExpanded ? "rotate-90 text-foreground" : ""
                            }`}
                          />
                        </div>
                      </button>
                    ) : (
                      /* Direct Leaf Link: item has no children, so clicking it navigates to the page */
                      <Link
                        href={docsHref(item.href)}
                        className={`group flex items-center justify-between rounded-md px-3 py-2 text-[13.5px] transition-colors ${
                          active
                            ? "bg-muted text-foreground font-semibold shadow-sm"
                            : "text-foreground hover:bg-muted"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {item.prefix && (
                            <span className="font-mono font-bold text-foreground text-sm shrink-0">
                              {item.prefix}
                            </span>
                          )}

                          {IconComponent && !item.prefix && (
                            <IconComponent className="size-4 shrink-0 text-foreground" />
                          )}

                          <span className="truncate text-foreground font-medium">
                            {item.title}
                          </span>
                        </div>

                        {item.badge && renderBadge(item.badge)}
                      </Link>
                    )}

                    {/* Expandable sub-items: The opened list contains the navigable links */}
                    {hasChildren && isExpanded && (
                      <div className="flex flex-col gap-0.5 pl-7 pr-1 pt-1.5 pb-1 border-l border-border ml-5 my-1">
                        {/* The parent is a page too. */}
                        <Link
                          href={docsHref(item.href)}
                          className={`flex items-center justify-between rounded px-2.5 py-1.5 text-xs transition-colors ${
                            pathname === item.href
                              ? "bg-muted text-foreground font-semibold"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          <span className="truncate text-foreground font-normal">
                            Overview
                          </span>
                        </Link>
                        {item.children?.map((child) => {
                          const childActive = isItemActive(child.href);
                          return (
                            <Link
                              key={child.id}
                              href={docsHref(child.href)}
                              className={`flex items-center justify-between rounded px-2.5 py-1.5 text-xs transition-colors ${
                                childActive
                                  ? "bg-muted text-foreground font-semibold"
                                  : "text-foreground hover:bg-muted"
                              }`}
                            >
                              <span className="truncate text-foreground font-normal">
                                {child.title}
                              </span>
                              {child.badge && renderBadge(child.badge)}
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
