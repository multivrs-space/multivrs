// For src/app/api/auth/[action]/route.ts:
//
//   export { GET, POST } from "@multivrs/swift-rust/handlers";
//
// Serves sign-in, sign-up, the callback from Multivrs Auth, sign-out and the
// session read by @multivrs/swift-rust/react, all under /api/auth.
import type { RouteHandlerContext } from "swift-rust/router";
import { defaultAuth } from "./index";

type Context = Pick<RouteHandlerContext, "request"> & { body?: unknown };

export const GET = (ctx: Context): Promise<Response> => defaultAuth().handlers.GET(ctx);
export const POST = (ctx: Context): Promise<Response> => defaultAuth().handlers.POST(ctx);
