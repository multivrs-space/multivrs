import { revalidatePath, revalidateTag } from "next/cache";
import type { NextRequest } from "next/server";
import { parseBody } from "next-sanity/webhook";
import { logError, logInfo } from "@/lib/services/logger.service";
import { DOCS_NAVIGATION_TAG, DOCS_PAGE_TAG } from "@/sanity/lib/docs.service";
import { LANGUAGES_TAG } from "@/sanity/lib/languages.service";
import { PRICING_COMPARISON_TAG } from "@/sanity/lib/pricing-comparison.service";
import { MAIL_QUICKSTARTS_TAG } from "@/sanity/lib/quickstarts.service";
import { TEMPLATE_CONTENT_TAG } from "@/sanity/lib/template-cache";

/** Every cache that holds Sanity content. */
const CONTENT_TAGS = [
  DOCS_NAVIGATION_TAG,
  DOCS_PAGE_TAG,
  LANGUAGES_TAG,
  MAIL_QUICKSTARTS_TAG,
  PRICING_COMPARISON_TAG,
  TEMPLATE_CONTENT_TAG,
];

interface ChangedDocument {
  _type?: string;
  _id?: string;
}

/**
 * Called by a Sanity webhook whenever content is published, changed or
 * deleted, so the site shows it on the next visit instead of a cached copy.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.SANITY_REVALIDATE_SECRET;
  if (!secret) {
    logError(
      "Sanity webhook",
      new Error("SANITY_REVALIDATE_SECRET is not set"),
    );
    return Response.json({ error: "Not configured" }, { status: 500 });
  }

  let parsed: Awaited<ReturnType<typeof parseBody<ChangedDocument>>>;
  try {
    // Waits a moment so the change has reached Sanity's CDN before we refetch.
    parsed = await parseBody<ChangedDocument>(request, secret, true);
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }
  if (!parsed.isValidSignature) {
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  for (const tag of CONTENT_TAGS) revalidateTag(tag, { expire: 0 });
  // Sanity's own fetches carry per-query tags we can't name here; the path
  // tags reach them too.
  revalidatePath("/", "layout");

  logInfo("Sanity webhook: content caches cleared", {
    type: parsed.body?._type ?? null,
    id: parsed.body?._id ?? null,
  });
  return Response.json({ revalidated: true });
}
