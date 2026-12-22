"use client";

import { createElement, Fragment, type ReactNode } from "react";
import { useMultivrs } from "./provider";

/** Words by the English ones, with the same `{names}` in them. */
export type Words = Record<string, string>;

export type Say = (english: string, values?: Record<string, string | number>) => string;

const NAME = /\{(\w+)\}/g;

/** What to say for some English: the developer's words, the language's, or it as it is. */
export function useWords(more?: Words): Say {
  const { words } = useMultivrs();
  return (english, values = {}) =>
    (words[english] || more?.[english] || english).replace(NAME, (whole, name: string) =>
      String(values[name] ?? whole),
    );
}

/** The same, with elements where the `{names}` are. */
export function withParts(said: string, parts: Record<string, ReactNode>): ReactNode {
  return said
    .split(NAME)
    .map((piece, at) =>
      createElement(Fragment, { key: at }, at % 2 ? (parts[piece] ?? `{${piece}}`) : piece),
    );
}
