import { test } from "bun:test";
import { serializeCookie } from "@multivrs/auth/web";
import { isRedirect, type RequestEvent } from "@sveltejs/kit";
import { settings, visit } from "../../auth/test/site";
import { getAuth, multivrsAuth } from "../src/server";

test("guards, signs in, refreshes and signs out", () =>
  visit((service) => {
    const auth = multivrsAuth({ ...settings, fetch: service.fetch });
    return async (request) => {
      const cookies: string[] = [];
      const event = {
        cookies: {
          set: (name: string, value: string, settings: never) =>
            cookies.push(serializeCookie(name, value, settings)),
        },
        locals: {},
        request,
        url: new URL(request.url),
      } as unknown as RequestEvent;
      const resolve = async () => {
        const session = getAuth(event);
        if (event.url.pathname === "/dashboard")
          return new Response(`Signed in as ${session?.userId}`);
        return new Response(session ? "in" : "out");
      };
      let response: Response;
      try {
        response = await auth.handle({ event, resolve });
      } catch (thrown) {
        if (!isRedirect(thrown)) throw thrown;
        const { location, status } = thrown;
        response = new Response(null, { headers: { location }, status });
      }
      // What SvelteKit does with event.cookies.
      const answer = new Response(response.body, response);
      for (const cookie of cookies) answer.headers.append("set-cookie", cookie);
      return answer;
    };
  }));
