"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useAccounts, useAuth, useUser } from "./hooks";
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
  className,
  style,
}: UserButtonProps) {
  const { isLoaded, isSignedIn, user } = useUser();
  const [managing, setManaging] = useState(false);
  // Back from connecting an account, which they started in the profile.
  useEffect(() => {
    const back = new URL(window.location.href).searchParams;
    const connecting = ["connect_token", "connect_notice", "connect_error"];
    if (!userProfileUrl && connecting.some((name) => back.has(name))) setManaging(true);
  }, [userProfileUrl]);
  if (!isLoaded || !isSignedIn) return null;
  return (
    <div className={className ? `mv-user ${className}` : "mv-user"} style={style}>
      <style>{CSS}</style>
      <Menu
        links={links}
        multipleAccounts={multipleAccounts}
        onManage={() => setManaging(true)}
        redirectTo={redirectTo}
        showName={showName}
        user={user}
        userProfileUrl={userProfileUrl}
      />
      {managing && <ProfileDialog onClose={() => setManaging(false)} redirectTo={redirectTo} />}
    </div>
  );
}

/** `<UserProfile />` over the page. The browser keeps focus in it and closes it on Escape. */
function ProfileDialog({ onClose, redirectTo }: { onClose: () => void; redirectTo?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const t = useWords();
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes a dialog
    <dialog
      aria-label={t("Your account")}
      className="mv-user-dialog"
      onClick={(event) => {
        // The dialog itself is only hit outside what's in it.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      onClose={onClose}
      ref={dialog}
    >
      <div className="mv-user-panel">
        <button
          aria-label={t("Close")}
          className="mv-user-close"
          onClick={() => dialog.current?.close()}
          type="button"
        >
          <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
            <path
              d="m4 4 8 8m0-8-8 8"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.5"
            />
          </svg>
        </button>
        <UserProfile redirectTo={redirectTo} />
      </div>
    </dialog>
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
  const { isGuest, signOut, signUp } = useAuth();
  const t = useWords();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = isGuest ? t("Guest") : displayName(user);
  const detail = user?.email && user.email !== label ? user.email : null;

  // The browser's own popover opens it, closes it on Escape or a click
  // elsewhere, and keeps it above everything. It only needs placing.
  useEffect(() => {
    const trigger = button.current;
    const popover = menu.current;
    if (!trigger || !popover) return;
    // Linked by element, not id, so it can't go wrong if the server and the
    // browser number their ids differently.
    trigger.popoverTargetElement = popover;
    const place = () => {
      const at = placeMenu(
        trigger.getBoundingClientRect(),
        { width: popover.offsetWidth, height: popover.offsetHeight },
        { width: document.documentElement.clientWidth, height: window.innerHeight },
      );
      popover.style.left = `${at.left}px`;
      popover.style.top = `${at.top}px`;
    };
    const stop = () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
    const toggled = (event: Event) => {
      stop();
      if ((event as ToggleEvent).newState !== "open") return;
      place();
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
    };
    popover.addEventListener("toggle", toggled);
    return () => {
      stop();
      popover.removeEventListener("toggle", toggled);
    };
  }, []);

  return (
    <>
      <button
        aria-label={label ? t("Account menu for {name}", { name: label }) : t("Account menu")}
        className="mv-user-trigger"
        ref={button}
        type="button"
      >
        <Avatar key={user?.imageUrl} label={label} url={user?.imageUrl} />
        {showName && label && <span className="mv-user-name">{label}</span>}
      </button>
      <div className="mv-user-menu" popover="auto" ref={menu}>
        <div className="mv-user-who">
          <Avatar key={user?.imageUrl} label={label} url={user?.imageUrl} />
          <div className="mv-user-text">
            <div className="mv-user-name">{label ?? t("Signed in")}</div>
            {detail && <div className="mv-user-detail">{detail}</div>}
          </div>
        </div>
        {isGuest ? (
          <button className="mv-user-item" onClick={() => void signUp()} type="button">
            {t("Create an account")}
          </button>
        ) : userProfileUrl ? (
          <a className="mv-user-item" href={userProfileUrl}>
            {t("Manage account")}
          </a>
        ) : (
          <button
            className="mv-user-item"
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
            className="mv-user-item"
            href={link.href}
            key={`${link.href} ${link.label}`}
            onClick={() => menu.current?.hidePopover()}
          >
            {link.label}
          </a>
        ))}
        <button className="mv-user-item" onClick={() => void signOut({ redirectTo })} type="button">
          {t("Sign out")}
        </button>
      </div>
    </>
  );
}

function Accounts() {
  const { others, switchTo, add } = useAccounts();
  const t = useWords();
  return (
    <div className="mv-user-others">
      {others.map((one) => {
        const label = one.name || one.email;
        return (
          <button
            className="mv-user-item mv-user-other"
            key={one.id}
            onClick={() => void switchTo(one.id)}
            type="button"
          >
            <Avatar label={label} />
            <span className="mv-user-text">
              <span className="mv-user-name">{label ?? t("Signed in")}</span>
              {one.email && one.email !== label && (
                <span className="mv-user-detail">{one.email}</span>
              )}
            </span>
          </button>
        );
      })}
      <button className="mv-user-item" onClick={() => void add()} type="button">
        {t("Add another account")}
      </button>
    </div>
  );
}

export function Avatar({ url, label }: { url?: string | null; label: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span aria-hidden="true" className="mv-user-avatar">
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

/** Under the button, lined up with its nearer edge; above when there's no room. */
export function placeMenu(
  trigger: { left: number; right: number; top: number; bottom: number },
  menu: { width: number; height: number },
  screen: { width: number; height: number },
): { left: number; top: number } {
  const gap = 8;
  const onRight = trigger.left + trigger.right > screen.width;
  const left = onRight ? trigger.right - menu.width : trigger.left;
  const below = trigger.bottom + gap;
  const above = trigger.top - gap - menu.height;
  return {
    left: Math.max(gap, Math.min(left, screen.width - menu.width - gap)),
    top: below + menu.height > screen.height && above >= gap ? above : below,
  };
}

// Two classes deep, so an app's own rules for every button or link don't leak in.
const CSS = `
:where(.dark, [data-theme="dark"]) .mv-user { color-scheme: dark; }
.mv-user {
  --mv-user-bg: var(--mv-background, light-dark(#ffffff, #18181b));
  --mv-user-fg: var(--mv-text, light-dark(#18181b, #fafafa));
  --mv-user-muted: var(--mv-muted, light-dark(#63636e, #a1a1aa));
  --mv-user-border: var(--mv-border, light-dark(#e4e4e7, #303036));
  --mv-user-accent: var(--mv-accent, light-dark(#18181b, #fafafa));
  display: inline-flex;
}
:where(.mv-user *) { box-sizing: border-box; }
.mv-user .mv-user-trigger {
  display: inline-flex; align-items: center; gap: 10px; margin: 0; padding: 0;
  border: 0; border-radius: 999px; background: none; color: inherit;
  font: inherit; font-size: 14px; cursor: pointer;
}
.mv-user .mv-user-trigger:focus-visible, .mv-user .mv-user-item:focus-visible {
  outline: 2px solid var(--mv-user-accent); outline-offset: 2px;
}
.mv-user .mv-user-avatar {
  display: inline-grid; place-items: center; flex: none; overflow: hidden;
  width: var(--mv-size, 32px); height: var(--mv-size, 32px); border-radius: 50%;
  background: var(--mv-user-accent); color: var(--mv-accent-text, light-dark(#ffffff, #18181b));
  font-size: calc(var(--mv-size, 32px) * 0.4); font-weight: 600; line-height: 1;
}
.mv-user .mv-user-avatar img { width: 100%; height: 100%; max-width: none; object-fit: cover; }
.mv-user .mv-user-menu {
  position: fixed; inset: auto; margin: 0; padding: 6px;
  width: max-content; min-width: 220px; max-width: min(320px, calc(100vw - 16px));
  border: 1px solid var(--mv-user-border); border-radius: var(--mv-radius, 12px);
  background: var(--mv-user-bg); color: var(--mv-user-fg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 0.16);
  font-size: 14px; line-height: 1.4; text-align: start;
}
.mv-user .mv-user-who {
  display: flex; align-items: center; gap: 12px; padding: 10px 10px 12px;
  margin-bottom: 6px; border-bottom: 1px solid var(--mv-user-border);
}
.mv-user .mv-user-text { min-width: 0; }
.mv-user .mv-user-name { font-weight: 500; }
.mv-user .mv-user-trigger .mv-user-name { padding-inline-end: 10px; }
.mv-user .mv-user-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mv-user .mv-user-detail { color: var(--mv-user-muted); font-size: 13px; }
.mv-user .mv-user-item {
  display: block; width: 100%; margin: 0; padding: 9px 10px; border: 0;
  border-radius: calc(var(--mv-radius, 12px) - 5px); background: none; color: inherit;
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
  border: 1px solid var(--mv-user-border); border-radius: calc(var(--mv-radius, 12px) + 4px);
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
