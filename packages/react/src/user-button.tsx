"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { type ScreenAppearance, useLook, usePart } from "./appearance";
import { useAccounts, useAuth, useUser } from "./hooks";
import { Dialog, useMenu } from "./overlay";
import type { Profile } from "./session";
import { UserProfile } from "./user-profile";
import { useWords } from "./words";

export interface UserButtonProps {
  /** Show their name beside the picture. */
  showName?: boolean;
  /** Your own links, between "Manage account" and "Sign out". */
  links?: { label: string; href: string }[];
  /** Let people sign in to several accounts and switch between them. */
  multipleAccounts?: boolean;
  /** Your page with `<UserProfile />` on it. Default: it opens over the page they're on. */
  userProfileUrl?: string;
  /** Where to go after signing out. A server app goes where its own setting says. */
  redirectTo?: string;
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/**
 * The signed-in person's picture, with a menu to manage their account and sign
 * out. Shows nothing when nobody is signed in.
 *
 * Set its colours with CSS variables on it or anything around it:
 * --mv-accent, --mv-accent-text, --mv-background, --mv-text, --mv-muted,
 * --mv-border, --mv-radius and --mv-size.
 */
export function UserButton({
  showName = false,
  links = [],
  multipleAccounts = false,
  userProfileUrl,
  redirectTo,
  appearance,
  className,
  style,
}: UserButtonProps) {
  const { css, dressed, root } = useLook("userButton", appearance);
  const { isLoaded, isSignedIn, user } = useUser();
  const t = useWords();
  const [managing, setManaging] = useState(false);
  // Back from connecting an account, which they started in the profile.
  useEffect(() => {
    const back = new URL(window.location.href).searchParams;
    const connecting = ["connect_token", "connect_notice", "connect_error"];
    if (!userProfileUrl && connecting.some((name) => back.has(name))) setManaging(true);
  }, [userProfileUrl]);
  if (!isLoaded || !isSignedIn) return null;
  return dressed(
    <div {...root("mv-user", className, style)}>
      <style>{css(USER_CSS)}</style>
      <Menu
        links={links}
        multipleAccounts={multipleAccounts}
        onManage={() => setManaging(true)}
        redirectTo={redirectTo}
        showName={showName}
        user={user}
        userProfileUrl={userProfileUrl}
      />
      {managing && (
        <Dialog label={t("Your account")} onClose={() => setManaging(false)}>
          <UserProfile redirectTo={redirectTo} />
        </Dialog>
      )}
    </div>,
  );
}

function Menu({
  user,
  showName,
  links,
  multipleAccounts,
  userProfileUrl,
  redirectTo,
  onManage,
}: Required<Pick<UserButtonProps, "showName" | "links" | "multipleAccounts">> &
  Pick<UserButtonProps, "redirectTo" | "userProfileUrl"> & {
    user: Profile | null;
    onManage: () => void;
  }) {
  const part = usePart();
  const { isGuest, signOut, signUp } = useAuth();
  const t = useWords();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = isGuest ? t("Guest") : displayName(user);
  const detail = user?.email && user.email !== label ? user.email : null;

  useMenu(button, menu);

  return (
    <>
      <button
        aria-label={label ? t("Account menu for {name}", { name: label }) : t("Account menu")}
        {...part("mv-user-trigger")}
        ref={button}
        type="button"
      >
        <Avatar key={user?.imageUrl} label={label} url={user?.imageUrl} />
        {showName && label && <span {...part("mv-user-name")}>{label}</span>}
      </button>
      <div {...part("mv-user-menu")} popover="auto" ref={menu}>
        <div {...part("mv-user-who")}>
          <Avatar key={user?.imageUrl} label={label} url={user?.imageUrl} />
          <div {...part("mv-user-text")}>
            <div {...part("mv-user-name")}>{label ?? t("Signed in")}</div>
            {detail && <div {...part("mv-user-detail")}>{detail}</div>}
          </div>
        </div>
        {isGuest ? (
          <button {...part("mv-user-item")} onClick={() => void signUp()} type="button">
            {t("Create an account")}
          </button>
        ) : userProfileUrl ? (
          <a {...part("mv-user-item")} href={userProfileUrl}>
            {t("Manage account")}
          </a>
        ) : (
          <button
            {...part("mv-user-item")}
            onClick={() => {
              menu.current?.hidePopover();
              onManage();
            }}
            type="button"
          >
            {t("Manage account")}
          </button>
        )}
        {multipleAccounts && !isGuest && <Accounts />}
        {links.map((link) => (
          <a
            key={`${link.href} ${link.label}`}
            {...part("mv-user-item")}
            href={link.href}
            onClick={() => menu.current?.hidePopover()}
          >
            {link.label}
          </a>
        ))}
        <button
          {...part("mv-user-item")}
          onClick={() => void signOut({ redirectTo })}
          type="button"
        >
          {t("Sign out")}
        </button>
      </div>
    </>
  );
}

function Accounts() {
  const part = usePart();
  const { others, switchTo, add } = useAccounts();
  const t = useWords();
  return (
    <div {...part("mv-user-others")}>
      {others.map((one) => {
        const label = one.name || one.email;
        return (
          <button
            key={one.id}
            {...part("mv-user-item mv-user-other")}
            onClick={() => void switchTo(one.id)}
            type="button"
          >
            <Avatar label={label} />
            <span {...part("mv-user-text")}>
              <span {...part("mv-user-name")}>{label ?? t("Signed in")}</span>
              {one.email && one.email !== label && (
                <span {...part("mv-user-detail")}>{one.email}</span>
              )}
            </span>
          </button>
        );
      })}
      <button {...part("mv-user-item")} onClick={() => void add()} type="button">
        {t("Add another account")}
      </button>
    </div>
  );
}

export function Avatar({ url, label }: { url?: string | null; label: string | null }) {
  const part = usePart();
  const [broken, setBroken] = useState(false);
  return (
    <span aria-hidden="true" {...part("mv-user-avatar")}>
      {url && !broken ? (
        <img alt="" onError={() => setBroken(true)} referrerPolicy="no-referrer" src={url} />
      ) : (
        initials(label)
      )}
    </span>
  );
}

export function displayName(user: Profile | null): string | null {
  return user?.name || user?.username || user?.email || null;
}

/** "Ada Lovelace" is AL; "ada@example.com" is A. */
export function initials(label: string | null): string {
  if (!label) return "";
  const words = label.includes("@") ? [label] : label.trim().split(/\s+/);
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked
    .map((word) => [...(word ?? "")][0] ?? "")
    .join("")
    .toUpperCase();
}

// Two classes deep, so an app's own rules for every button or link don't leak in.
export const USER_CSS = `
:where(.dark, [data-theme="dark"]) .mv-user { color-scheme: dark; }
.mv-user {
  --mv-user-bg: var(--mv-background, var(--mv-t-background, light-dark(#ffffff, #18181b)));
  --mv-user-fg: var(--mv-text, var(--mv-t-text, light-dark(#18181b, #fafafa)));
  --mv-user-muted: var(--mv-muted, var(--mv-t-muted, light-dark(#63636e, #a1a1aa)));
  --mv-user-border: var(--mv-border, var(--mv-t-border, light-dark(#e4e4e7, #303036)));
  --mv-user-accent: var(--mv-accent, var(--mv-t-accent, light-dark(#18181b, #fafafa)));
  --mv-user-accent-text: var(--mv-accent-text, var(--mv-t-accent-text, light-dark(#ffffff, #18181b)));
  --mv-user-radius: var(--mv-radius, var(--mv-t-radius, 12px));
  --mv-user-inner: max(0px, min(var(--mv-user-radius), 18px) - 5px);
  --mv-user-text: var(--mv-font-size, 14px);
  display: inline-flex; font-family: var(--mv-font, inherit);
}
:where(.mv-user *) { box-sizing: border-box; }
.mv-user .mv-user-trigger {
  display: inline-flex; align-items: center; gap: 10px; margin: 0; padding: 0;
  border: 0; border-radius: 999px; background: none; color: inherit;
  font: inherit; font-size: var(--mv-user-text); cursor: pointer;
}
.mv-user .mv-user-trigger:focus-visible, .mv-user .mv-user-item:focus-visible {
  outline: 2px solid var(--mv-user-accent); outline-offset: 2px;
}
.mv-user .mv-user-avatar {
  display: inline-grid; place-items: center; flex: none; overflow: hidden;
  width: var(--mv-size, 32px); height: var(--mv-size, 32px); border-radius: 50%;
  background: var(--mv-user-accent); color: var(--mv-user-accent-text);
  font-size: calc(var(--mv-size, 32px) * 0.4); font-weight: 600; line-height: 1;
}
.mv-user .mv-user-avatar img { width: 100%; height: 100%; max-width: none; object-fit: cover; }
.mv-user .mv-user-menu {
  position: fixed; inset: auto; margin: 0; padding: 6px;
  width: max-content; min-width: 220px; max-width: min(320px, calc(100vw - 16px));
  border: 1px solid var(--mv-user-border); border-radius: min(var(--mv-user-radius), 18px);
  background: var(--mv-user-bg); color: var(--mv-user-fg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 0.16);
  font-size: var(--mv-user-text); line-height: 1.4; text-align: start;
}
.mv-user .mv-user-who {
  display: flex; align-items: center; gap: 12px; padding: 10px 10px 12px;
  margin-bottom: 6px; border-bottom: 1px solid var(--mv-user-border);
}
.mv-user .mv-user-text { min-width: 0; }
.mv-user .mv-user-name { font-weight: 500; }
.mv-user .mv-user-trigger .mv-user-name { padding-inline-end: 10px; }
.mv-user .mv-user-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mv-user .mv-user-detail { color: var(--mv-user-muted); font-size: calc(var(--mv-user-text) - 1px); }
.mv-user .mv-user-item {
  display: block; width: 100%; margin: 0; padding: 9px 10px; border: 0;
  border-radius: var(--mv-user-inner); background: none; color: inherit;
  font: inherit; text-align: start; text-decoration: none; cursor: pointer;
}
.mv-user .mv-user-others {
  margin-block: 6px; padding-block: 6px; border-block: 1px solid var(--mv-user-border);
}
.mv-user .mv-user-other { display: flex; align-items: center; gap: 12px; }
.mv-user .mv-user-other .mv-user-text > * { display: block; }
.mv-user .mv-user-dialog {
  width: min(680px, calc(100vw - 24px)); max-width: none; max-height: calc(100dvh - 48px);
  margin: auto; padding: 0; overflow: auto; overscroll-behavior: contain;
  border: 1px solid var(--mv-user-border); border-radius: calc(var(--mv-user-radius) + 4px);
  background: var(--mv-user-bg); color: var(--mv-user-fg);
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.24); text-align: start;
}
.mv-user .mv-user-dialog::backdrop { background: rgb(0 0 0 / 0.5); }
.mv-user .mv-user-panel { position: relative; }
.mv-user .mv-user-panel h2 { text-transform: none; letter-spacing: normal; }
.mv-user .mv-user-panel .mv-form { max-width: none; padding-top: 52px; border: 0; border-radius: 0; background: none; }
.mv-user .mv-user-close {
  position: absolute; inset-block-start: 14px; inset-inline-end: 14px; z-index: 1;
  display: grid; place-items: center; width: 32px; height: 32px; margin: 0; padding: 0;
  border: 0; border-radius: 8px; background: none; color: var(--mv-user-muted); cursor: pointer;
}
.mv-user .mv-user-close:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.mv-user .mv-user-close:focus-visible { outline: 2px solid var(--mv-user-accent); outline-offset: 2px; }
.mv-user .mv-user-item:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
`;
