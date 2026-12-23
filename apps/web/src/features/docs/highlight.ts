/**
 * Colours for the docs' code, in every language they show. It knows comments,
 * strings, numbers and words, not grammar: enough to read by, with nothing to
 * download.
 */
export type TokenKind = "comment" | "string" | "number" | "keyword" | "type";

export interface Token {
  text: string;
  kind?: TokenKind;
}

const words = (list: string) => new Set(list.split(" "));

const C_LIKE = words(
  "abstract any as async await bool boolean break case catch chan char class const continue declare default defer delete do double else enum export extends false final finally float fn for foreach from func function global go goto if impl implements import in instanceof int interface internal let long loop map match mod mut namespace new nil null of override package private protected pub public range readonly record return satisfies select self static string struct super switch this throw throws trait true try type typeof undefined unsafe use using val var virtual void where while with yield",
);
const PYTHON = words(
  "and as async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
);
const RUBY = words(
  "and begin break case class def do else elsif end ensure false for if in module next nil not or require rescue return self super then true unless until when while yield",
);
const SQL = words(
  "add all alter and as asc between by cascade case check column constraint create cross default delete desc distinct drop else end exists false for foreign from full function grant group having if in index inner insert interval into is join key left like limit not null offset on or order outer policy primary references returning revoke right row security select set table then to true union unique update using values view when where with",
);
const SHELL = words(
  "case do done elif else esac export fi for function if in then while",
);

interface Language {
  keywords: Set<string>;
  /** What starts a comment that ends with its line. */
  line: string[];
  block?: boolean;
  anyCase?: boolean;
}

const cLike: Language = { block: true, keywords: C_LIKE, line: ["//"] };
const shell: Language = { keywords: SHELL, line: ["#"] };
const LANGUAGES: Record<string, Language> = {
  bash: shell,
  env: shell,
  json: { keywords: words("false null true"), line: [] },
  php: { block: true, keywords: C_LIKE, line: ["//", "#"] },
  python: { keywords: PYTHON, line: ["#"] },
  ruby: { keywords: RUBY, line: ["#"] },
  sql: { anyCase: true, block: true, keywords: SQL, line: ["--"] },
  text: { keywords: new Set(), line: [] },
  toml: { keywords: words("false true"), line: ["#"] },
  yaml: { keywords: words("false null true"), line: ["#"] },
};
/** A web address holds "//" too, but always after a colon. */
const startsComment = (code: string, at: number, sign: string) =>
  code.startsWith(sign, at) &&
  (sign === "//"
    ? code[at - 1] !== ":"
    : sign !== "#" || at === 0 || /\s/.test(code[at - 1] ?? ""));

export function highlight(code: string, name = "tsx"): Token[] {
  const language = LANGUAGES[name] ?? cLike;
  const tokens: Token[] = [];
  const add = (text: string, kind?: TokenKind) => {
    const last = tokens.at(-1);
    if (last && last.kind === kind) last.text += text;
    else if (text) tokens.push({ kind, text });
  };
  const until = (end: number, start: number) =>
    end < start ? code.length : end;

  for (let at = 0; at < code.length; ) {
    const char = code[at] ?? "";
    if (language.line.some((sign) => startsComment(code, at, sign))) {
      const end = until(code.indexOf("\n", at), at);
      add(code.slice(at, end), "comment");
      at = end;
    } else if (language.block && code.startsWith("/*", at)) {
      const end = until(code.indexOf("*/", at + 2) + 2, at + 2);
      add(code.slice(at, end), "comment");
      at = end;
    } else if (name !== "text" && /["'`]/.test(char)) {
      const three = char.repeat(3);
      const quote = code.startsWith(three, at) ? three : char;
      let end = at + quote.length;
      while (end < code.length && !code.startsWith(quote, end)) {
        // An apostrophe in a sentence isn't a string: strings end on their line.
        if (code[end] === "\n" && quote.length === 1 && char !== "`") break;
        end += code[end] === "\\" ? 2 : 1;
      }
      const closed = code.startsWith(quote, end);
      if (closed) end += quote.length;
      else end = at + 1;
      add(code.slice(at, end), closed ? "string" : undefined);
      at = end;
    } else if (/[A-Za-z_$]/.test(char)) {
      const word = /^[\w$]+/.exec(code.slice(at, at + 200))?.[0] ?? char;
      const known = language.anyCase ? word.toLowerCase() : word;
      const property = code[at - 1] === ".";
      add(
        word,
        !property && language.keywords.has(known)
          ? "keyword"
          : /^[A-Z][a-z]/.test(word) && name !== "text" && language !== shell
            ? "type"
            : undefined,
      );
      at += word.length;
    } else if (/\d/.test(char)) {
      const number =
        /^[\d_.]*\d|^\d/.exec(code.slice(at, at + 64))?.[0] ?? char;
      add(number, name === "text" ? undefined : "number");
      at += number.length;
    } else {
      add(char);
      at++;
    }
  }
  return tokens;
}
