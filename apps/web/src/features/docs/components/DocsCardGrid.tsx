"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { stegaClean } from "next-sanity";
import { docsIcon } from "../docs-icons";
import { docsSdk } from "../sdks";
import { useDocsHref, useDocsSdk } from "./DocsSdkContext";
import { DocsSdkLogo } from "./DocsSdkLogo";

export interface DocsCard {
  _key: string;
  title: string;
  description?: string;
  href?: string;
  icon?: string;
  sdk?: string;
  badge?: string;
  /** Only shown to readers of these SDKs; empty means everyone. */
  showFor?: string[];
}

interface DocsCardGridValue {
  layout?: "cards" | "list";
  columns?: 2 | 3 | 4;
  items?: DocsCard[];
}

const COLUMNS: Record<number, string> = {
  2: "md:grid-cols-2",
  3: "md:grid-cols-2 lg:grid-cols-3",
  4: "md:grid-cols-2 xl:grid-cols-4",
};

function CardMark({ card, boxed }: { card: DocsCard; boxed: boolean }) {
  const sdk = docsSdk(card.sdk);
  const Icon = docsIcon(card.icon);
  const mark = sdk ? (
    <DocsSdkLogo sdk={sdk} size={boxed ? 18 : 22} />
  ) : Icon ? (
    <Icon className={boxed ? "size-[18px]" : "size-[22px]"} strokeWidth={1.6} />
  ) : null;
  if (!mark) return null;
  return boxed ? (
    <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-muted text-foreground">
      {mark}
    </span>
  ) : (
    <span className="flex size-7 shrink-0 items-center justify-center pt-0.5 text-muted-foreground">
      {mark}
    </span>
  );
}

function CardBadge({ badge }: { badge?: string }) {
  if (!badge) return null;
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-border/60 bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
      {badge}
    </span>
  );
}

/** Links as boxed cards or an icon list, from a Sanity cardGrid block. */
export function DocsCardGrid({ value }: { value: DocsCardGridValue }) {
  const [sdk, setSdk] = useDocsSdk();
  const docsHref = useDocsHref();
  // Draft previews carry invisible editing marks; values that drive behaviour
  // must be compared without them.
  const items = (value.items ?? [])
    .map((card) => ({
      ...card,
      href: stegaClean(card.href),
      icon: stegaClean(card.icon),
      sdk: stegaClean(card.sdk),
      showFor: stegaClean(card.showFor),
    }))
    .filter((card) => !card.showFor?.length || card.showFor.includes(sdk));
  if (items.length === 0) return null;
  const boxed = stegaClean(value.layout) !== "list";
  const columns = stegaClean(value.columns) ?? 3;

  return (
    <div
      className={`not-prose my-2 grid grid-cols-1 ${COLUMNS[columns] ?? COLUMNS[3]} ${
        boxed ? "gap-4" : "gap-x-10 gap-y-7"
      }`}
    >
      {items.map((card) => {
        const external = card.href?.startsWith("http");
        const body = (
          <>
            <CardMark card={card} boxed={boxed} />
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className="flex items-center gap-2 text-[14.5px] font-semibold text-foreground">
                <span className="truncate">{card.title}</span>
                {external && (
                  <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <CardBadge badge={card.badge} />
              </span>
              {card.description && (
                <span className="text-[13.5px] leading-relaxed text-muted-foreground">
                  {card.description}
                </span>
              )}
            </span>
          </>
        );
        const className = boxed
          ? "group flex h-full flex-col gap-4 rounded-xl border border-border bg-card p-5 transition-colors hover:border-ring"
          : "group flex gap-4 rounded-lg transition-opacity";
        // A framework card opens its page in that framework.
        const pick = () => {
          if (card.sdk) setSdk(card.sdk, { navigate: false });
        };

        if (!card.href) {
          return (
            <div key={card._key} className={className}>
              {body}
            </div>
          );
        }
        return external ? (
          <a
            key={card._key}
            href={card.href}
            target="_blank"
            rel="noreferrer"
            onClick={pick}
            className={`${className} ${boxed ? "" : "hover:opacity-80"}`}
          >
            {body}
          </a>
        ) : (
          <Link
            key={card._key}
            href={docsHref(card.href, card.sdk)}
            onClick={pick}
            className={`${className} ${boxed ? "" : "hover:opacity-80"}`}
          >
            {body}
          </Link>
        );
      })}
    </div>
  );
}
