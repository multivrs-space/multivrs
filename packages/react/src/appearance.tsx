"use client";

import type {
  Appearance,
  AppearanceColor,
  AppearancePart,
  AppearanceScreen,
  ScreenAppearance,
} from "@multivrs/auth/browser";
import { type CSSProperties, createContext, type ReactNode, useContext, useMemo } from "react";

export type {
  Appearance,
  AppearanceColor,
  AppearancePage,
  AppearancePart,
  AppearanceScreen,
  AppearanceTheme,
  ScreenAppearance,
} from "@multivrs/auth/browser";

/** A part of a screen, by the class it has. */
const PARTS: Record<string, AppearancePart> = {
  "mv-form-head": "header",
  "mv-form-logo": "logo",
  "mv-form-title": "title",
  "mv-form-lede": "subtitle",
  "mv-form-error": "error",
  "mv-org-error": "error",
  "mv-form-note": "notice",
  "mv-form-providers": "providers",
  "mv-form-provider": "providerButton",
  "mv-form-provider-icon": "providerIcon",
  "mv-form-provider-label": "providerLabel",
  "mv-form-or": "divider",
  "mv-form-fields": "fields",
  "mv-form-field": "field",
  "mv-form-label": "label",
  "mv-form-input": "input",
  "mv-form-hint": "hint",
  "mv-form-check": "checkbox",
  "mv-form-main": "button",
  "mv-org-answer": "button",
  "mv-form-links": "links",
  "mv-form-link": "link",
  "mv-form-swap": "switch",
  "mv-form-legal": "legal",
  "mv-form-foot": "footer",
  "mv-form-qr": "qrCode",
  "mv-form-codes": "backupCodes",
  "mv-form-wait": "loading",
  "mv-page": "page",
  "mv-page-main": "pageMain",
  "mv-page-art": "pageAside",
  "mv-page-image": "pageImage",
  "mv-page-brand": "pageBrand",
  "mv-page-headline": "pageHeadline",
  "mv-page-tagline": "pageTagline",
  "mv-page-home": "pageLink",
  "mv-user-trigger": "trigger",
  "mv-user-avatar": "avatar",
  "mv-user-menu": "menu",
  "mv-user-who": "menuHeader",
  "mv-user-item": "menuItem",
  "mv-user-others": "menuGroup",
  "mv-org-count": "count",
  "mv-user-name": "name",
  "mv-user-detail": "detail",
  "mv-user-dialog": "dialog",
  "mv-user-close": "dialogClose",
  "mv-profile-part": "section",
  "mv-profile-title": "sectionTitle",
  "mv-profile-row": "row",
  "mv-profile-body": "rowForm",
  "mv-acting-stop": "button",
};

type Variables = Record<`--mv-${string}`, string>;

const INK = "light-dark(#18181b, #fafafa)";

/**
 * The ready-made looks: what the CSS falls back to, so your own variables and
 * options still win.
 */
const THEMES: Record<NonNullable<ScreenAppearance["theme"]>, Variables> = {
  default: {},
  soft: {
    "--mv-t-background": "light-dark(#ffffff, #1c1c20)",
    "--mv-t-page": "light-dark(#f4f4f6, #111113)",
    "--mv-t-border": "light-dark(#ececf0, #2c2c32)",
    "--mv-t-input": "light-dark(#f4f4f6, #27272c)",
    "--mv-t-radius": "24px",
    "--mv-t-control-radius": "999px",
    "--mv-t-shadow": "0 1px 2px rgb(0 0 0 / 0.04), 0 20px 48px -20px rgb(0 0 0 / 0.18)",
  },
  sharp: {
    "--mv-t-background": "light-dark(#ffffff, #0a0a0a)",
    "--mv-t-page": "light-dark(#ffffff, #0a0a0a)",
    "--mv-t-border": INK,
    "--mv-t-radius": "0px",
    "--mv-t-control-radius": "0px",
    "--mv-t-heading-weight": "700",
  },
  paper: {
    "--mv-t-background": "light-dark(#fffdf8, #211f1b)",
    "--mv-t-page": "light-dark(#f5f0e6, #181613)",
    "--mv-t-text": "light-dark(#2b2620, #f3ede1)",
    "--mv-t-muted": "light-dark(#6d6457, #b3a999)",
    "--mv-t-border": "light-dark(#ded5c4, #413c34)",
    "--mv-t-heading-font": '"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif',
    "--mv-t-heading-weight": "500",
    "--mv-t-radius": "6px",
    "--mv-t-control-radius": "4px",
  },
  // The same on a light page, so nothing here has a light side.
  midnight: {
    "--mv-t-background": "#12131a",
    "--mv-t-page": "#090a0f",
    "--mv-t-input": "#1b1d27",
    "--mv-t-text": "#f2f3f8",
    "--mv-t-muted": "#a0a4b8",
    "--mv-t-border": "#2b2e3d",
    "--mv-t-danger": "#ff9a8f",
    "--mv-t-radius": "16px",
    "--mv-t-control-radius": "10px",
  },
  // The variables a shadcn/ui app has already.
  shadcn: {
    "--mv-t-accent": "var(--primary)",
    "--mv-t-accent-text": "var(--primary-foreground)",
    "--mv-t-background": "var(--card)",
    "--mv-t-page": "var(--background)",
    "--mv-t-text": "var(--card-foreground)",
    "--mv-t-muted": "var(--muted-foreground)",
    "--mv-t-border": "var(--border)",
    "--mv-t-danger": "var(--destructive)",
    "--mv-t-radius": "calc(var(--radius) + 4px)",
    "--mv-t-control-radius": "calc(var(--radius) - 2px)",
  },
};

const size = (value: string | number) => (typeof value === "number" ? `${value}px` : value);
const colour = (value: AppearanceColor) =>
  typeof value === "string" ? value : `light-dark(${value.light}, ${value.dark})`;

/** One look on top of another. */
export function onTop<Look extends ScreenAppearance>(
  under: Look,
  over: ScreenAppearance | undefined,
): Look {
  if (!over) return under;
  // An option left undefined says nothing.
  const given = Object.fromEntries(Object.entries(over).filter(([, value]) => value !== undefined));
  const merged: Look = { ...under, ...given };
  if (over.colors) merged.colors = { ...under.colors, ...over.colors };
  if (over.providers) merged.providers = { ...under.providers, ...over.providers };
  if (over.page) merged.page = { ...(under.page || {}), ...over.page };
  if (over.classes && under.classes) {
    const classes = { ...under.classes };
    for (const [part, name] of Object.entries(over.classes) as [AppearancePart, string][])
      classes[part] = classes[part] ? `${classes[part]} ${name}` : name;
    merged.classes = classes;
  }
  if (over.styles && under.styles) {
    const styles = { ...under.styles };
    for (const [part, css] of Object.entries(over.styles) as [
      AppearancePart,
      Record<string, string | number>,
    ][])
      styles[part] = { ...styles[part], ...css };
    merged.styles = styles;
  }
  return merged;
}

/** What a look comes to on a screen's outermost element. */
export function variablesOf(look: ScreenAppearance): CSSProperties {
  const css: Record<string, string | undefined> = { ...THEMES[look.theme ?? "default"] };
  const { accent, accentText, background, border, danger, input, muted, page, text } =
    look.colors ?? {};
  const set = (name: string, value: string | undefined) => {
    if (value !== undefined) css[`--mv-${name}`] = value;
  };
  const inked = (value: AppearanceColor | undefined) =>
    value === undefined ? undefined : colour(value);
  const sized = (value: string | number | undefined) =>
    value === undefined ? undefined : size(value);
  set("accent", inked(accent));
  set("accent-text", inked(accentText));
  set("background", inked(background));
  set("border", inked(border));
  set("danger", inked(danger));
  set("input", inked(input));
  set("muted", inked(muted));
  set("page", inked(page));
  set("text", inked(text));
  set("font", look.font);
  set("heading-font", look.headingFont);
  set("font-size", sized(look.fontSize));
  set("radius", sized(look.radius));
  set("control-radius", sized(look.controlRadius));
  set("spacing", sized(look.spacing));
  set("width", sized(look.width));
  const mode = look.mode ?? (look.theme === "midnight" ? "dark" : "page");
  if (mode !== "page") css.colorScheme = mode === "system" ? "light dark" : mode;
  return css as CSSProperties;
}

/** Split a list of selectors at the commas between them, not the ones inside. */
function selectors(list: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < list.length; at++) {
    const letter = list[at];
    if (letter === "(") depth++;
    else if (letter === ")") depth--;
    else if (letter === "," && !depth) {
      found.push(list.slice(from, at));
      from = at + 1;
    }
  }
  found.push(list.slice(from));
  return found.map((one) => one.trim());
}

const softened = new Map<string, string>();

/**
 * The same CSS, weaker than any one class, so the app's classes win. Each rule
 * still beats one for a plain element, and ours keep their order: a selector
 * counts as many made-up elements as it had classes, and two more.
 */
export function soften(css: string): string {
  const known = softened.get(css);
  if (known) return known;
  const soft = css.replace(/([^{};]+)\{/g, (whole, list: string) => {
    if (list.trim().startsWith("@")) return whole;
    const weaker = selectors(list).map((selector) => {
      const [, plain = selector, pseudo = ""] = /^(.*?)(::[\w-]+)?$/s.exec(selector) ?? [];
      const counted = plain.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
      const weight = (counted.match(/[.:[]/g)?.length ?? 0) + 2;
      return `:where(${plain}):not(${Array(weight).fill("mv-x").join(" ")})${pseudo}`;
    });
    return `\n${weaker.join(", ")} {`;
  });
  softened.set(css, soft);
  return soft;
}

/** Attributes for one part of a screen: our classes, and what the app adds. */
export type PartOf = (names: string) => { className: string; style?: CSSProperties };

interface Shown {
  /** What screens inside this one start from. */
  appearance: Appearance;
  part: PartOf;
}

const plain: PartOf = (className) => ({ className });
const Context = createContext<Shown>({ appearance: {}, part: plain });

const partOf = ({ classes, styles }: ScreenAppearance): PartOf =>
  !classes && !styles
    ? plain
    : (names) => {
        const part = PARTS[names.split(" ", 1)[0] ?? ""];
        const own = part && classes?.[part];
        return {
          className: own ? `${names} ${own}` : names,
          style: part && (styles?.[part] as CSSProperties | undefined),
        };
      };

/** For the elements inside a screen. */
export const usePart = (): PartOf => useContext(Context).part;

/** What every screen looks like, from the provider. */
export function AppearanceProvider({
  appearance,
  children,
}: {
  appearance: Appearance | undefined;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ appearance: appearance ?? {}, part: plain }), [appearance]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export interface Look {
  look: ScreenAppearance;
  part: PartOf;
  /** Our CSS, as this app wants it. */
  css(text: string): string;
  /** Attributes for the outermost element. */
  root(names: string, className?: string, style?: CSSProperties): ReturnType<PartOf>;
  /** Wrap the screen, so what's in it looks the same. */
  dressed(screen: ReactNode): ReactNode;
}

/** How this screen looks: the provider's, then its own. */
export function useLook(screen: AppearanceScreen, own: ScreenAppearance | undefined): Look {
  const { appearance: under } = useContext(Context);
  return useMemo(() => {
    const appearance = onTop(under, own);
    // What's said about one screen beats what's said about all of them, and
    // what's said on the screen itself beats both.
    const look = onTop(onTop(under, under[screen]), own);
    const part = partOf(look);
    const layer = appearance.cssLayer;
    const theirs = !!look.classes;
    return {
      look,
      part,
      css: (text) => {
        const ours = theirs ? soften(text) : text;
        return layer && /^[\w.-]+$/.test(layer) ? `@layer ${layer} {${ours}}` : ours;
      },
      root: (names, className, style) => ({
        className: [names, look.classes?.root, className].filter(Boolean).join(" "),
        style: { ...variablesOf(look), ...look.styles?.root, ...style },
      }),
      dressed: (inside) => (
        <Context.Provider value={{ appearance, part }}>{inside}</Context.Provider>
      ),
    };
  }, [under, own, screen]);
}
