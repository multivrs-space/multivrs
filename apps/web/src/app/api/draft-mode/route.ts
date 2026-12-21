import { draftMode } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";

/**
 * Local preview of unpublished Sanity drafts:
 * /api/draft-mode?redirect=/docs/auth turns it on, adding &off=1 turns it off.
 * Only on a development server; production has no way in here.
 */
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV !== "development") {
    return new NextResponse(null, { status: 404 });
  }
  const params = request.nextUrl.searchParams;
  const mode = await draftMode();
  if (params.get("off") === "1") mode.disable();
  else mode.enable();

  // Only paths on this site.
  const target = params.get("redirect") ?? "/docs";
  const path =
    target.startsWith("/") && !target.startsWith("//") ? target : "/docs";
  return NextResponse.redirect(new URL(path, request.url));
}
