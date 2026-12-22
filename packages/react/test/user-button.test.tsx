import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { type InitialSession, MultivrsProvider, UserButton, type UserButtonProps } from "../src";
import { placeMenu } from "../src/overlay";
import { initials } from "../src/user-button";

const user = {
  id: "user_1",
  email: "ada@example.com",
  emailVerified: true,
  username: null,
  name: "Ada Lovelace",
  imageUrl: null,
  isGuest: false,
};
const page = (initial: InitialSession | null | undefined, props: UserButtonProps = {}) =>
  renderToString(
    <MultivrsProvider initialSession={initial}>
      <UserButton {...props} />
    </MultivrsProvider>,
  );
const signedIn = { userId: "user_1", sessionId: "sess_1", user };

describe("UserButton", () => {
  test("shows nothing until someone is signed in", () => {
    expect(page(null)).toBe("");
    expect(page(undefined)).toBe("");
  });

  test("shows who is signed in, and the app's own links", () => {
    const html = page(signedIn, { links: [{ label: "Billing", href: "/billing" }] });
    expect(html).toContain("Account menu for Ada Lovelace");
    expect(html).toContain("ada@example.com");
    expect(html).toContain("Manage account");
    expect(html).toContain('href="/billing"');
    expect(html).toContain("Sign out");
  });

  test("works before the profile has loaded", () => {
    const html = page({ ...signedIn, user: null });
    expect(html).toContain('aria-label="Account menu"');
    expect(html).toContain("Sign out");
  });

  test("its styles reach the page unescaped", () => {
    expect(page(signedIn)).toContain('[data-theme="dark"]');
  });

  test("initials", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("ada@example.com")).toBe("A");
    expect(initials("Ada King Lovelace")).toBe("AL");
    expect(initials(null)).toBe("");
  });

  test("the menu stays on the screen", () => {
    const menu = { width: 240, height: 200 };
    const screen = { width: 1000, height: 800 };
    // Top right: under it, lined up with its right edge.
    expect(placeMenu({ left: 950, right: 982, top: 10, bottom: 42 }, menu, screen)).toEqual({
      left: 742,
      top: 50,
    });
    // Bottom left, as in a sidebar: above it.
    expect(placeMenu({ left: 16, right: 48, top: 750, bottom: 782 }, menu, screen)).toEqual({
      left: 16,
      top: 542,
    });
  });
});
