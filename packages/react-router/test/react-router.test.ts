import { expect, test } from "bun:test";
import { createStaticHandler, RouterContextProvider } from "react-router";
import { settings, visit } from "../../auth/test/site";
import { getAuth, multivrsAuth } from "../src/server";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    const { queryRoute } = createStaticHandler([
      {
        children: [
          { ...auth.handlers, id: "auth", path: "api/auth/*" },
          {
            id: "home",
            index: true,
            loader: ({ context }) => new Response(getAuth(context) ? "in" : "out"),
          },
          {
            id: "dashboard",
            loader: ({ context }) => new Response(`Signed in as ${getAuth(context)?.userId}`),
            path: "dashboard",
          },
        ],
        id: "root",
        middleware: [auth.middleware as never],
        path: "/",
      },
    ]);
    return async (request) => {
      const { pathname } = new URL(request.url);
      const routeId = pathname === "/" ? "home" : pathname === "/dashboard" ? "dashboard" : "auth";
      const response = await queryRoute(request, {
        generateMiddlewareResponse: async (ask) => {
          try {
            return await ask(request);
          } catch (thrown) {
            if (thrown instanceof Response) return thrown;
            throw thrown;
          }
        },
        requestContext: new RouterContextProvider(),
        routeId,
      });
      expect(response).toBeInstanceOf(Response);
      return response;
    };
  }));
