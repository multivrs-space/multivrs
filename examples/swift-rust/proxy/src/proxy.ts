import type { RouteRequest } from "swift-rust/router";

const LANGUAGES = ["en", "fr"];

// Sends visitors of the home page to their language: the one they picked
// before (a cookie), else their browser's, else English.
export default function proxy(ctx: RouteRequest) {
  const wanted = ctx.cookies.get("lang") ?? ctx.headers.get("accept-language")?.slice(0, 2);
  const lang = wanted && LANGUAGES.includes(wanted) ? wanted : "en";
  return { kind: "redirect" as const, to: `/${lang}` };
}

// Run only for the home page. Without a matcher it runs before every page.
export const matcher = ["/"];
