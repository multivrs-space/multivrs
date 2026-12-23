"use client";

import { type CSSProperties, useRef, useState } from "react";
import { type ScreenAppearance, useLook, usePart } from "./appearance";
import { CreateOrganization, why } from "./create-organization";
import { OrganizationProfile } from "./organization-profile";
import { useOrganizations } from "./organizations";
import { Dialog, useMenu } from "./overlay";
import { Avatar, USER_CSS } from "./user-button";
import { useWords } from "./words";

export interface OrganizationSwitcherProps {
  /** Leave out working in none of them, for apps that need one. */
  hidePersonal?: boolean;
  /** Your page with `<OrganizationProfile />` on it. Default: it opens over the page. */
  organizationProfileUrl?: string;
  /** Your page with `<CreateOrganization />` on it. Default: it opens over the page. */
  createOrganizationUrl?: string;
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/**
 * The organization they're working in, with a menu to switch, answer
 * invitations, manage it or create one. Shows nothing until someone is signed
 * in and your Auth app has organizations on. Takes the same CSS variables as
 * `<UserButton />`.
 */
export function OrganizationSwitcher({
  hidePersonal = false,
  organizationProfileUrl,
  createOrganizationUrl,
  appearance,
  className,
  style,
}: OrganizationSwitcherProps) {
  const { css, dressed, root } = useLook("organizationSwitcher", appearance);
  const mine = useOrganizations();
  const t = useWords();
  const [open, setOpen] = useState<"manage" | "create" | null>(null);
  if (!mine.isLoaded || !mine.enabled) return null;
  return dressed(
    <div {...root("mv-user", className, style)}>
      <style>{css(USER_CSS + CSS)}</style>
      <Menu
        createUrl={createOrganizationUrl}
        hidePersonal={hidePersonal}
        mine={mine}
        onOpen={setOpen}
        profileUrl={organizationProfileUrl}
      />
      {open === "manage" && (
        <Dialog label={t("Organization")} onClose={() => setOpen(null)}>
          <OrganizationProfile />
        </Dialog>
      )}
      {open === "create" && (
        <Dialog label={t("Create an organization")} onClose={() => setOpen(null)}>
          <CreateOrganization onCreated={() => setOpen(null)} />
        </Dialog>
      )}
    </div>,
  );
}

function Menu({
  mine,
  hidePersonal,
  profileUrl,
  createUrl,
  onOpen,
}: {
  mine: ReturnType<typeof useOrganizations>;
  hidePersonal: boolean;
  profileUrl?: string;
  createUrl?: string;
  onOpen(what: "manage" | "create"): void;
}) {
  const part = usePart();
  const t = useWords();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useMenu(button, menu);
  const { active, organizations, invitations, suggestions } = mine;
  const label = active?.name ?? (hidePersonal ? t("Choose an organization") : t("Personal"));

  async function run(task: () => Promise<void>, closes = true) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await task();
      if (closes) menu.current?.hidePopover();
    } catch (problem) {
      setError(why(problem, t));
    } finally {
      setBusy(false);
    }
  }
  const item = (what: "manage" | "create", words: string, url?: string) =>
    url ? (
      <a {...part("mv-user-item")} href={url}>
        {words}
      </a>
    ) : (
      <button
        {...part("mv-user-item")}
        onClick={() => {
          menu.current?.hidePopover();
          onOpen(what);
        }}
        type="button"
      >
        {words}
      </button>
    );
  const place = (id: string | null, name: string, url: string | null, role?: string) => {
    const here = (active?.id ?? null) === id;
    return (
      <button
        aria-current={here || undefined}
        {...part("mv-user-item mv-user-other")}
        disabled={busy}
        key={id ?? "personal"}
        onClick={() => (here ? menu.current?.hidePopover() : void run(() => mine.switchTo(id)))}
        type="button"
      >
        <Avatar key={url} label={name} url={url} />
        <span {...part("mv-user-text")}>
          <span {...part("mv-user-name")}>{name}</span>
          {role && <span {...part("mv-user-detail")}>{roleName(role, t)}</span>}
        </span>
        {here && <Check />}
      </button>
    );
  };

  return (
    <>
      <button
        aria-label={t("Organization: {name}", { name: label })}
        {...part("mv-user-trigger mv-org-trigger")}
        ref={button}
        type="button"
      >
        <Avatar key={active?.imageUrl} label={label} url={active?.imageUrl} />
        <span {...part("mv-user-name")}>{label}</span>
        {invitations.length > 0 && <span {...part("mv-org-count")}>{invitations.length}</span>}
        <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
          <path
            d="m5 6 3-3 3 3M5 10l3 3 3-3"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
        </svg>
      </button>
      <div aria-busy={busy} {...part("mv-user-menu mv-org-menu")} popover="auto" ref={menu}>
        {error && (
          <p {...part("mv-org-error")} role="alert">
            {error}
          </p>
        )}
        <div {...part("mv-org-list")}>
          {!hidePersonal && place(null, t("Personal"), null)}
          {organizations.map((one) => place(one.id, one.name, one.imageUrl, one.role))}
        </div>
        {invitations.length > 0 && (
          <div {...part("mv-user-others")}>
            {invitations.map((one) => (
              <div {...part("mv-org-invited")} key={one.id}>
                <Avatar label={one.organizationName} url={one.organizationImageUrl} />
                <span {...part("mv-user-text")}>
                  <span {...part("mv-user-name")}>{one.organizationName}</span>
                  <span {...part("mv-user-detail")}>{t("Invited you to join")}</span>
                </span>
                <button
                  aria-label={t("Join {name}", { name: one.organizationName })}
                  {...part("mv-org-answer")}
                  disabled={busy}
                  onClick={() => void run(() => mine.accept(one.id))}
                  type="button"
                >
                  {t("Join")}
                </button>
                <button
                  aria-label={t("Decline {name}", { name: one.organizationName })}
                  {...part("mv-org-answer mv-org-decline")}
                  disabled={busy}
                  onClick={() => void run(() => mine.decline(one.id), false)}
                  type="button"
                >
                  {t("Decline")}
                </button>
              </div>
            ))}
          </div>
        )}
        {suggestions.length > 0 && (
          <div {...part("mv-user-others")}>
            {suggestions.map((one) => (
              <div {...part("mv-org-invited")} key={one.organizationId}>
                <Avatar label={one.organizationName} url={one.organizationImageUrl} />
                <span {...part("mv-user-text")}>
                  <span {...part("mv-user-name")}>{one.organizationName}</span>
                  <span {...part("mv-user-detail")}>{t("Open to your email address")}</span>
                </span>
                <button
                  aria-label={t("Join {name}", { name: one.organizationName })}
                  {...part("mv-org-answer")}
                  disabled={busy}
                  onClick={() => void run(() => mine.join(one.organizationId))}
                  type="button"
                >
                  {t("Join")}
                </button>
              </div>
            ))}
          </div>
        )}
        {(active || mine.canCreate) && (
          <div {...part("mv-org-more")}>
            {active && item("manage", t("Manage organization"), profileUrl)}
            {mine.canCreate && item("create", t("Create an organization"), createUrl)}
          </div>
        )}
      </div>
    </>
  );
}

/** Ours in their language; the app's own by the name it gave them. */
export function roleName(
  key: string,
  t: (english: string) => string,
  roles: { key: string; name: string }[] = [],
): string {
  const named = roles.find((role) => role.key === key)?.name;
  if (key === "admin") return t("Admin");
  if (key === "member" && (!named || named === "Member")) return t("Member");
  return named || key.charAt(0).toUpperCase() + key.slice(1).replace(/[-_]/g, " ");
}

function Check() {
  const part = usePart();
  return (
    <svg
      aria-hidden="true"
      {...part("mv-org-check")}
      fill="none"
      height="16"
      viewBox="0 0 16 16"
      width="16"
    >
      <path
        d="m3.5 8.5 3 3 6-7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

// On top of the user button's, which it shares its look with.
const CSS = `
.mv-user .mv-org-trigger {
  max-width: 100%; padding: 4px 8px 4px 4px; border-radius: var(--mv-user-inner);
}
.mv-user .mv-org-trigger:hover { background: color-mix(in srgb, currentColor 6%, transparent); }
.mv-user .mv-org-trigger .mv-user-name {
  max-width: 200px; padding: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.mv-user .mv-org-trigger svg { flex: none; color: var(--mv-user-muted); }
.mv-user .mv-org-trigger .mv-user-avatar, .mv-user .mv-org-menu .mv-user-avatar { border-radius: 8px; }
.mv-user .mv-org-count {
  min-width: 20px; padding: 1px 6px; border-radius: 10px; background: var(--mv-user-accent);
  color: var(--mv-user-accent-text); font-size: 12px; font-weight: 600;
  text-align: center;
}
.mv-user .mv-org-menu { min-width: 280px; }
.mv-user .mv-org-list { max-height: 320px; overflow-y: auto; }
.mv-user .mv-org-check { flex: none; margin-inline-start: auto; }
.mv-user .mv-org-invited { display: flex; align-items: center; gap: 12px; padding: 9px 10px; }
.mv-user .mv-org-invited .mv-user-text { flex: 1; }
.mv-user .mv-org-invited .mv-user-text > * { display: block; }
.mv-user .mv-org-invited .mv-user-detail { white-space: normal; }
.mv-user .mv-org-answer {
  flex: none; margin: 0; padding: 5px 10px; border: 1px solid transparent; border-radius: 7px;
  background: var(--mv-user-accent); color: var(--mv-user-accent-text);
  font: inherit; font-size: 13px; font-weight: 500; cursor: pointer;
}
.mv-user .mv-org-answer:focus-visible { outline: 2px solid var(--mv-user-accent); outline-offset: 2px; }
.mv-user .mv-org-decline { border-color: var(--mv-user-border); background: none; color: inherit; }
.mv-user .mv-org-more {
  margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--mv-user-border);
}
.mv-user .mv-user-others + .mv-org-more { margin-top: 0; padding-top: 0; border-top: 0; }
.mv-user .mv-user-others:last-child { margin-bottom: 0; padding-bottom: 0; border-bottom: 0; }
.mv-user .mv-org-error {
  margin: 0 0 6px; padding: 9px 10px; color: var(--mv-danger, var(--mv-t-danger, light-dark(#b42318, #ff9a8f))); font-size: 13px;
}
`;
