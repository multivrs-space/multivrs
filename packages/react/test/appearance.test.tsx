import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { type Appearance, MultivrsProvider, SignIn } from "../src";
import { onTop, soften } from "../src/appearance";

const page = (appearance?: Appearance, form = <SignIn />) =>
  renderToString(
    <MultivrsProvider appearance={appearance} initialSession={null}>
      {form}
    </MultivrsProvider>,
  );

describe("appearance", () => {
  test("is there in the first HTML", () => {
    const html = page({ colors: { accent: { light: "#0a7", dark: "#1c9" } }, radius: 4 });
    expect(html).toContain("--mv-accent:light-dark(#0a7, #1c9)");
    expect(html).toContain("--mv-radius:4px");
  });

  test("lays out the page around the form", () => {
    expect(page()).not.toContain("<aside");
    const html = page({ page: { layout: "split", headline: "Ship it", homeUrl: "/" } });
    expect(html).toContain("mv-page mv-split");
    expect(html).toContain("Ship it");
    expect(html).toContain('href="/"');
  });

  test("the component beats its name on the provider, which beats the rest", () => {
    const all: Appearance = {
      font: "A",
      fontSize: 1,
      radius: 1,
      signIn: { fontSize: 2, radius: 2 },
    };
    const html = page(all, <SignIn appearance={{ radius: 3 }} />);
    expect(html).toContain("--mv-font:A");
    expect(html).toContain("--mv-font-size:2px");
    expect(html).toContain("--mv-radius:3px");
  });

  test("puts the app's classes and styles on a part", () => {
    const html = page({ classes: { title: "big" }, styles: { title: { color: "red" } } });
    expect(html).toContain('class="mv-form-title big" style="color:red"');
  });

  test("adds classes up", () => {
    expect(onTop({ classes: { button: "a" } }, { classes: { button: "b" } }).classes?.button).toBe(
      "a b",
    );
  });

  test("our rules weigh less than one class, and keep their order", () => {
    expect(soften(".mv-form .mv-form-main:hover { color: red; }")).toContain(
      ":where(.mv-form .mv-form-main:hover):not(mv-x mv-x mv-x mv-x mv-x) {",
    );
    expect(soften("@media (x) { .a::before { b: c; } }")).toContain(
      ":where(.a):not(mv-x mv-x mv-x)::before {",
    );
  });
});
