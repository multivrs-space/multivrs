import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { MultivrsProvider, SignedIn, SignedOut, SignInButton } from "../src";

describe("components", () => {
  test("the first render already knows who the server saw", () => {
    const page = (initial: Parameters<typeof MultivrsProvider>[0]["initialSession"]) =>
      renderToString(
        <MultivrsProvider initialSession={initial}>
          <SignedIn>welcome back</SignedIn>
          <SignedOut>
            <SignInButton />
          </SignedOut>
        </MultivrsProvider>,
      );
    expect(page({ userId: "user_1", sessionId: "sess_1", user: null })).toContain("welcome back");
    const out = page(null);
    expect(out).toContain("Sign in");
    expect(out).not.toContain("welcome back");
    // Unknown until the browser asks: neither, so nothing flashes.
    const unknown = page(undefined);
    expect(unknown).not.toContain("Sign in");
    expect(unknown).not.toContain("welcome back");
  });
});
