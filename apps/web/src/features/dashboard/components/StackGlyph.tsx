import type { FrameworkId } from "@multivrs/config";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One line-drawn mark per framework and language, in the dashboard's icon
 * style: 24px grid, 1.75 stroke, `currentColor`. They sit inside the round
 * chips of the repository list, so they share one weight and size whatever
 * the brand's own logo looks like.
 */
const FRAMEWORK_GLYPHS: Record<FrameworkId, ReactNode> = {
  go: <Monogram text="Go" />,
  h3: <Monogram text="h3" />,
  hono: (
    <path d="M12 3.5c2.9 3.3 5 6.1 5 9.6a5 5 0 0 1-10 0c0-1.9.8-3.5 2-4.7.3 1.7 1.1 2.7 2.2 2.7-.6-2.5-.3-5 .8-7.6Z" />
  ),
  nextjs: (
    <>
      <path d="M8.5 16.5v-9l8.25 10.75" />
      <path d="M15.5 7.5v5.25" />
    </>
  ),
  node: (
    <>
      <path d="M12 3 19.75 7.5v9L12 21l-7.75-4.5v-9Z" />
      <path d="M10 15.25V9.5m0 2a2 2 0 0 1 4 0v3.75" />
    </>
  ),
  python: (
    <>
      <path d="M8 8.5V5.5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2V10a2 2 0 0 1-2 2h-4a2 2 0 0 0-2 2v4.5a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-3" />
      <path d="M12 8.5H5.5a2 2 0 0 0-2 2V14a2 2 0 0 0 2 2H8M12 15.5h6.5a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2H16" />
      <path d="M10.75 6h.01M13.25 18h.01" />
    </>
  ),
  remix: (
    <>
      <path d="M8 18V6h5.5a3.25 3.25 0 0 1 0 6.5H8" />
      <path d="m13 12.5 4 5.5" />
    </>
  ),
  ruby: (
    <>
      <path d="M7.25 5h9.5l3.75 4.5L12 19.5 3.5 9.5Z" />
      <path d="M3.5 9.5h17M8.5 9.5 12 19.5l3.5-10M9.5 5l-1 4.5M14.5 5l1 4.5" />
    </>
  ),
  static: (
    <>
      <rect height="14" rx="2.5" width="17" x="3.5" y="5" />
      <path d="M3.5 9h17M6.5 7h.01M8.75 7h.01" />
    </>
  ),
  "swift-rust": (
    <>
      <path d="M12 2.75v1.5M12 19.75v1.5M2.75 12h1.5M19.75 12h1.5M5.45 5.45l1.05 1.05M17.5 17.5l1.05 1.05M5.45 18.55l1.05-1.05M17.5 6.5l1.05-1.05" />
      <path
        d="M13.6 6.5 8.4 13h3.1l-.9 4.5 5.2-6.5h-3.1Z"
        fill="currentColor"
        strokeWidth={1.25}
      />
    </>
  ),
  vite: <path d="M13.5 3 6.75 13h5L10.5 21l6.75-10.25h-5Z" />,
};

/** Keyed by GitHub's `language` value; the rest fall back to an initial. */
const LANGUAGE_GLYPHS: Record<string, ReactNode> = {
  "C#": <Monogram text="C#" />,
  Elixir: (
    <path d="M12 3.5c3 4 5.25 7.4 5.25 10.5a5.25 5.25 0 0 1-10.5 0C6.75 10.9 9 7.5 12 3.5Z" />
  ),
  Go: FRAMEWORK_GLYPHS.go,
  Java: (
    <>
      <path d="M5.5 11h11v3.5a5.5 5.5 0 0 1-11 0Z" />
      <path d="M16.5 12h1a2 2 0 0 1 0 4h-1.25M9 4.5c-1 1 1 2-0 3.25M12.5 4.5c-1 1 1 2 0 3.25" />
    </>
  ),
  JavaScript: <Monogram text="JS" />,
  PHP: <Monogram text="php" />,
  Python: FRAMEWORK_GLYPHS.python,
  Ruby: FRAMEWORK_GLYPHS.ruby,
  Rust: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 2.75V5M12 19v2.25M2.75 12H5M19 12h2.25M5.45 5.45l1.6 1.6M16.95 16.95l1.6 1.6M5.45 18.55l1.6-1.6M16.95 7.05l1.6-1.6" />
      <path d="M10 15.5v-7h2.5a2 2 0 0 1 0 4H10m2.5 0 2 3" />
    </>
  ),
  TypeScript: <Monogram text="TS" />,
};

function Monogram({ text }: { text: string }) {
  // Letters carry no stroke, so they run larger than the line marks to weigh
  // the same; the baseline sits so capitals centre on the 24px grid.
  const size = text.length > 2 ? 9 : text.length > 1 ? 10.5 : 12;
  return (
    <text
      fill="currentColor"
      fontSize={size}
      fontWeight={650}
      letterSpacing="-0.02em"
      stroke="none"
      textAnchor="middle"
      x="12"
      y={12 + size * 0.36}
    >
      {text}
    </text>
  );
}

/** The mark for a framework, else a language, else the name's initial. */
export function StackGlyph({
  className,
  framework,
  language,
  name,
}: {
  className?: string;
  framework?: FrameworkId | null;
  language?: string | null;
  name: string;
}) {
  const glyph = (framework ? FRAMEWORK_GLYPHS[framework] : undefined) ??
    (language ? LANGUAGE_GLYPHS[language] : undefined) ?? (
      <Monogram text={(name.trim()[0] ?? "?").toUpperCase()} />
    );
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.75}
      viewBox="0 0 24 24"
    >
      {glyph}
    </svg>
  );
}
