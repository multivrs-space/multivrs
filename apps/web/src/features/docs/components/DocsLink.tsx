"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useDocsHref } from "./DocsSdkContext";

/** A link that keeps the reader in their SDK's docs. */
export function DocsLink({
  href,
  sdk,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & {
  href: string;
  /** Open the page in this SDK instead. */
  sdk?: string;
}) {
  const docsHref = useDocsHref();
  return <Link href={docsHref(href, sdk)} {...props} />;
}
