// A page in a browser, with a site behind it that has the Multivrs sign-in
// routes. The other frameworks' tests use it too.

import { Window } from "happy-dom";

export const ADA = {
  id: "user_ada",
  name: "Ada Lovelace",
  email: "ada@example.com",
  image_url: null,
};

const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokenFor = (claims: object) => `${base64({ alg: "none" })}.${base64(claims)}.x`;

/** The site: who is signed in, and what it was asked. */
export function site() {
  const asked: { path: string; body: unknown }[] = [];
  let signedIn = false;
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, "https://app.example.com");
    const body = typeof init.body === "string" && init.body ? JSON.parse(init.body) : null;
    asked.push({ path: url.pathname + url.search, body });
    const [, , , route] = url.pathname.split("/");
    if (route === "session") {
      if (!signedIn) return Response.json({ signedIn: false });
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const claims = { exp, sid: "ses_1", sub: ADA.id };
      return Response.json({
        expiresAt: exp,
        sessionId: "ses_1",
        signedIn: true,
        token: tokenFor(claims),
        user: ADA,
        userId: ADA.id,
      });
    }
    if (route === "sign-out") {
      signedIn = false;
      return Response.json({});
    }
    if (route === "flow" && init.method !== "POST") {
      return Response.json({
        badge: false,
        botProtection: false,
        color: "#1a7f5a",
        development: false,
        emailCode: false,
        guest: false,
        ink: "#ffffff",
        invitedEmail: null,
        logoUrl: null,
        minPasswordLength: 8,
        name: "Acme",
        next: null,
        notice: null,
        oneTapClientId: null,
        password: true,
        phrases: {},
        privacyUrl: null,
        providerButtons: [{ color: "", id: "google", ink: "", label: "Google", logoUrl: null }],
        providers: ["google"],
        termsRequired: false,
        termsUrl: null,
        username: false,
        waitlist: false,
      });
    }
    if (route === "flow") {
      if (body?.password !== "correct horse") {
        const error = { code: "refused", message: "That email or password is incorrect." };
        return Response.json({ error }, { status: 400 });
      }
      signedIn = true;
      return Response.json({ status: "signed_in" });
    }
    if (route === "accounts") return Response.json({ accounts: [] });
    return Response.json({ data: [], enabled: false });
  };
  return {
    asked,
    fetch: fetch as typeof globalThis.fetch,
    signIn: () => {
      signedIn = true;
    },
  };
}

/** Make this process a page of that site. Import what draws on it afterwards. */
export function openPage(behind: ReturnType<typeof site>, address = "/") {
  const window = new Window({ url: `https://app.example.com${address}` });
  // happy-dom looks these up on its window when it reads selectors.
  Object.assign(window, { Error, SyntaxError, TypeError });
  const own = new Set(["fetch", "console", "process", "performance", "crypto"]);
  for (const name of Object.getOwnPropertyNames(window)) {
    if (own.has(name) || name in globalThis) continue;
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => (window as unknown as Record<string, unknown>)[name],
      set: (value) => {
        Object.defineProperty(globalThis, name, { configurable: true, value, writable: true });
      },
    });
  }
  for (const name of ["Event", "CustomEvent", "EventTarget", "MessageEvent", "FormData"] as const) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: window[name],
      writable: true,
    });
  }
  Object.assign(globalThis, { document: window.document, window: globalThis });
  Object.assign(globalThis, {
    addEventListener: window.addEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    fetch: behind.fetch,
    removeEventListener: window.removeEventListener.bind(window),
  });
  return window;
}

/** Wait for something to be true of the page. */
export async function until<Found>(look: () => Found, what = "it"): Promise<NonNullable<Found>> {
  const start = Date.now();
  for (;;) {
    const found = look();
    if (found) return found;
    if (Date.now() - start > 3_000) {
      throw new Error(
        `Waited for ${what}, but the page says: ${document.body.textContent?.replace(/\/\*.*?\*\/|[^{}]*\{[^{}]*\}/g, "")}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function type(field: Element | null, text: string) {
  const input = field as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
