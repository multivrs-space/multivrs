"use client";

import type { CSSProperties } from "react";
import { type ScreenAppearance, useLook } from "./appearance";
import { useAuth, useUser } from "./hooks";
import { useWords } from "./words";

export interface ActingBannerProps {
  /** Where to go when they stop, such as your admin page. */
  redirectTo?: string;
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/**
 * A bar across the bottom of the page while one of your own people is signed
 * in as a user, with a way to stop. Nobody else ever sees it. Put it in your
 * layout once.
 */
export function ActingBanner({ redirectTo, appearance, className, style }: ActingBannerProps) {
  const { css, dressed, part, root } = useLook("actingBanner", appearance);
  const { actor, userId, signOut } = useAuth();
  const { user } = useUser();
  const t = useWords();
  if (!actor) return null;
  const name = user?.name || user?.email || userId || "";
  return dressed(
    <div {...root("mv-acting", className, style)} role="status">
      <style>{css(CSS)}</style>
      <span>{t("{actor}, you're signed in as {name}.", { actor, name })}</span>
      <button
        {...part("mv-acting-stop")}
        onClick={() => void signOut({ redirectTo })}
        type="button"
      >
        {t("Stop")}
      </button>
    </div>,
  );
}

const CSS = `
.mv-acting {
  position: fixed; inset: auto 0 0; z-index: 2147483000; display: flex; align-items: center;
  justify-content: center; flex-wrap: wrap; gap: 6px 16px; padding: 10px 16px;
  padding-bottom: calc(10px + env(safe-area-inset-bottom)); background: #18181b; color: #ffffff;
  font-size: 14px; line-height: 1.4;
}
.mv-acting span { overflow-wrap: anywhere; }
.mv-acting button {
  margin: 0; padding: 5px 12px; border: 1px solid rgb(255 255 255 / 0.4); border-radius: 7px;
  background: none; color: inherit; font: inherit; font-weight: 500; cursor: pointer;
}
.mv-acting button:hover { background: rgb(255 255 255 / 0.12); }
.mv-acting button:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }
`;
