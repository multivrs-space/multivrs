import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { stegaClean } from "next-sanity";
import { Suspense } from "react";
import { DocsContentRenderer } from "@/features/docs/components/DocsContentRenderer";
import { DocsSdkRedirect } from "@/features/docs/components/DocsSdkContext";
import { DocsTOC } from "@/features/docs/components/DocsTOC";
import { DEFAULT_DOCS_SDK, DOCS_SDKS, docsSdk } from "@/features/docs/sdks";
import { getDocPageBySlug } from "@/sanity/lib/docs.service";
import { getSanityLanguages } from "@/sanity/lib/languages.service";
import {
  getDynamicFetchOptions,
  sanityFetchStaticParams,
} from "@/sanity/lib/live";
import { allDocPageSlugsQuery } from "@/sanity/lib/queries";

interface DocsSlugPageProps {
  params: Promise<{
    slug: string[];
  }>;
}

export async function generateStaticParams() {
  const { data } = await sanityFetchStaticParams({
    query: allDocPageSlugsQuery,
  });

  const paths: Array<{ slug: string[] }> = [];
  if (Array.isArray(data)) {
    for (const item of data as Array<{ slug?: string; perSdk?: boolean }>) {
      if (item?.slug && item.slug.trim()) {
        const segments = item.slug.split("/");
        paths.push({ slug: segments });
        // Each SDK's version of the page, e.g. /docs/nextjs/auth/quickstart.
        if (item.perSdk) {
          for (const sdk of DOCS_SDKS)
            paths.push({ slug: [sdk.id, ...segments] });
        }
      }
    }
  }
  return paths;
}

/**
 * /docs/<sdk>/<page> is that SDK's version of a page; anything else is the
 * page itself. A page whose own slug matches wins, so /docs/swift-rust stays
 * the swift-rust page.
 */
async function resolveDoc(
  slug: string[],
  fetchOptions: Awaited<ReturnType<typeof getDynamicFetchOptions>>,
) {
  const [first, ...rest] = slug;
  if (rest.length > 0 && docsSdk(first)) {
    const doc = await getDocPageBySlug(rest.join("/"), fetchOptions);
    if (doc) return { doc, sdk: first };
  }
  return {
    doc: await getDocPageBySlug(slug.join("/"), fetchOptions),
    sdk: null,
  };
}

export async function generateMetadata({
  params,
}: DocsSlugPageProps): Promise<Metadata> {
  const { slug } = await params;
  const fetchOptions = await getDynamicFetchOptions();
  const { doc, sdk } = await resolveDoc(slug, fetchOptions);

  if (!doc) {
    return {
      title: "Page Not Found · Multivrs Docs",
    };
  }

  const sdkName = doc.perSdk && sdk ? docsSdk(sdk)?.name : undefined;
  return {
    title: sdkName
      ? `${doc.title} (${sdkName}) · Multivrs Docs`
      : `${doc.title} · Multivrs Docs`,
    description:
      doc.summary || "Multivrs developer documentation and API reference.",
    alternates: {
      canonical: doc.perSdk
        ? `/docs/${sdk ?? DEFAULT_DOCS_SDK}/${doc.slug}`
        : `/docs/${doc.slug}`,
    },
  };
}

function extractHeadings(
  body: any,
  sdk: string,
): Array<{ id: string; text: string; level: number }> {
  if (!Array.isArray(body)) return [];
  const headings: Array<{ id: string; text: string; level: number }> = [];

  for (const block of body) {
    // A section's headings count for the SDKs it is shown to.
    if (block._type === "sdkSection") {
      if (stegaClean(block.sdks)?.includes(sdk)) {
        headings.push(...extractHeadings(block.body, sdk));
      }
      continue;
    }
    if (
      block._type === "block" &&
      (block.style === "h2" || block.style === "h3")
    ) {
      const text = block.children?.map((c: any) => c.text).join("") || "";
      if (text.trim()) {
        const id = text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        headings.push({
          id,
          text,
          level: block.style === "h2" ? 2 : 3,
        });
      }
    }
  }

  return headings;
}

async function SlugContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ slug: string[] }>;
}) {
  const { slug } = await paramsPromise;
  const fetchOptions = await getDynamicFetchOptions();
  const [{ doc, sdk }, languages] = await Promise.all([
    resolveDoc(slug, fetchOptions),
    getSanityLanguages(fetchOptions),
  ]);

  if (!doc) {
    notFound();
  }
  // The page is the same for every SDK: one address is enough.
  if (sdk && !doc.perSdk) {
    redirect(`/docs/${doc.slug}`);
  }

  const headings = extractHeadings(doc.body, sdk ?? DEFAULT_DOCS_SDK);

  return (
    <div className="flex w-full min-h-[calc(100vh-4rem)]">
      {/* Main Content Area: Purely rendered from Sanity */}
      <main className="flex-1 min-w-0 flex justify-center">
        <DocsContentRenderer doc={doc} languages={languages} />
      </main>

      {/* Right On This Page TOC extracted dynamically from document headings */}
      {headings.length > 0 && <DocsTOC headings={headings} />}
      {doc.perSdk && !sdk && <DocsSdkRedirect />}
    </div>
  );
}

export default function DocsSlugPage({ params }: DocsSlugPageProps) {
  return (
    <Suspense
      fallback={
        <div className="flex w-full min-h-screen">
          <div className="flex-1 p-10 animate-pulse bg-card" />
        </div>
      }
    >
      <SlugContent paramsPromise={params} />
    </Suspense>
  );
}
