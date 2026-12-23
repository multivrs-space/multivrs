import { expect, test } from "bun:test";
import { highlight } from "./highlight";

const kinds = (code: string, language?: string) =>
  highlight(code, language)
    .filter((token) => token.kind)
    .map(({ kind, text }) => [kind, text]);

test("no character is lost, whatever the language", () => {
  const code = `const a = "it's"; // don't\n/* open\nfetch('https://x.y/z') # 1.5 \`b\${c}\` \\`;
  for (const language of ["tsx", "python", "sql", "bash", "json", "text", "??"])
    expect(
      highlight(code, language)
        .map((token) => token.text)
        .join(""),
    ).toBe(code);
});

test("comments, strings and words", () => {
  expect(kinds(`const url = "https://a.b"; // here`)).toEqual([
    ["keyword", "const"],
    ["string", `"https://a.b"`],
    ["comment", "// here"],
  ]);
  expect(kinds("SELECT id FROM t -- all", "sql")).toEqual([
    ["keyword", "SELECT"],
    ["keyword", "FROM"],
    ["comment", "-- all"],
  ]);
  expect(kinds("curl https://a.b/#c", "bash")).toEqual([]);
  expect(kinds("a.delete(); // it")).toEqual([["comment", "// it"]]);
});
