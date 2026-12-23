import { test } from "bun:test";
import { settings, visit } from "../../auth/test/site";
import { multivrsAuth } from "../src/server";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    const run = auth.middleware.options.server as unknown as (
      asked: object,
    ) => Promise<Response | { response: Response }>;
    return async (request) => {
      const { pathname } = new URL(request.url);
      // The page, given what the middleware passes on.
      const next = async ({ context }: { context: { auth: { userId: string } | null } }) => ({
        context,
        pathname,
        request,
        response: new Response(
          pathname === "/dashboard"
            ? `Signed in as ${context.auth?.userId}`
            : context.auth
              ? "in"
              : "out",
        ),
      });
      const result = await run({ context: {}, handlerType: "router", next, pathname, request });
      return result instanceof Response ? result : result.response;
    };
  }));
