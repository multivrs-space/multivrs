"use client";

import { type CSSProperties, type ReactNode, useCallback, useEffect, useState } from "react";
import { type ScreenAppearance, useLook } from "./appearance";
import { why } from "./create-organization";
import {
  Domains,
  type EmailDomain,
  GROUPS_CSS,
  Heading,
  type Team,
  Teams,
} from "./organization-groups";
import { roleName } from "./organization-switcher";
import { organizationsChanged } from "./organizations";
import { useMultivrs, useSessionState } from "./provider";
import { Field, Fields } from "./sign-in";
import { FORM_CSS } from "./sign-in-styles";
import { Avatar } from "./user-button";
import { Row } from "./user-profile";
import { PROFILE_CSS } from "./user-profile-styles";
import { useWords } from "./words";

export interface OrganizationProfileProps {
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/** What Auth says about it, at /v1/me/organizations/{id}. */
interface Whole {
  id: string;
  slug: string;
  name: string;
  image_url: string | null;
  role: string;
  members: {
    user_id: string;
    email: string | null;
    name: string | null;
    image_url: string | null;
    role: string;
    teams?: string[];
  }[];
  /** Only when the app has teams on. */
  teams?: Team[];
  /** Only when the app has email domains on, and they may change them. */
  domains?: EmailDomain[];
  total_members: number;
  invitations: { id: string; email: string; role: string }[];
  roles: { key: string; name: string; permissions: string[] }[];
  can: { manage: boolean; manage_members: boolean; manage_teams?: boolean; delete: boolean };
}

/**
 * The organization they're working in, on a page of yours: its name and
 * picture, its people and their roles, and invitations. It offers what their
 * role allows, and takes the same CSS variables as `<SignIn />`.
 */
export function OrganizationProfile({ appearance, className, style }: OrganizationProfileProps) {
  const { organization } = useSessionState();
  if (!organization) return null;
  // Another organization starts afresh.
  return (
    <Profile
      appearance={appearance}
      className={className}
      id={organization.id}
      key={organization.id}
      style={style}
    />
  );
}

function Profile({ id, appearance, className, style }: OrganizationProfileProps & { id: string }) {
  const { css, dressed, part, root } = useLook("organizationProfile", appearance);
  const { source } = useMultivrs();
  const { userId } = useSessionState();
  const t = useWords();
  const [whole, setWhole] = useState<Whole | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const base = `/organizations/${id}`;

  const load = useCallback(
    (search = "") => {
      const asked = search ? `?query=${encodeURIComponent(search)}` : "";
      return source.account<Whole>(`${base}${asked}`);
    },
    [source, base],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words don't change what to ask
  useEffect(() => {
    let gone = false;
    // They type; ask once they pause.
    const later = setTimeout(
      () =>
        load(query).then(
          (found) => !gone && setWhole(found),
          (problem) => !gone && setError(why(problem, t)),
        ),
      query ? 250 : 0,
    );
    return () => {
      gone = true;
      clearTimeout(later);
    };
  }, [load, query]);

  /** One change at a time. `leave` when they may no longer be in it; `stay` keeps the row open. */
  async function change<T>(
    path: string,
    body: Record<string, unknown>,
    done: string | ((answer: T) => string | null),
    after?: "leave" | "stay",
  ) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const answer = await source.account<T>(`${base}${path}`, body);
      if (after !== "stay") setOpen(null);
      setNote((typeof done === "string" ? done : done(answer)) || null);
      if (after === "leave") await source.update();
      else setWhole(await load(query));
      organizationsChanged();
    } catch (problem) {
      setError(why(problem, t));
    } finally {
      setBusy(false);
    }
  }
  const toggle = (row: string) => {
    setOpen(open === row ? null : row);
    setError(null);
    setNote(null);
  };
  const shell = (body: ReactNode) =>
    dressed(
      <div aria-busy={busy || !whole} {...root("mv-form mv-profile", className, style)}>
        <style>{css(FORM_CSS + PROFILE_CSS + CSS + GROUPS_CSS)}</style>
        {error && (
          <div {...part("mv-form-error")} ref={seen} role="alert">
            {error}
          </div>
        )}
        {note && (
          <p key={note} {...part("mv-form-note")} ref={seen} role="status">
            {note}
          </p>
        )}
        {body}
      </div>,
    );
  if (!whole)
    return shell(
      !error && (
        <div aria-hidden="true" {...part("mv-form-wait")}>
          <span />
          <span />
          <span />
        </div>
      ),
    );

  const { can, roles } = whole;
  const role = (key: string) => roleName(key, t, roles);
  // Nobody hands out more than they have.
  const own = new Set(roles.find((one) => one.key === whole.role)?.permissions);
  const givable = roles.filter(
    (one) => whole.role === "admin" || one.permissions.every((key) => own.has(key)),
  );
  const mayGive = (key: string) => givable.some((one) => one.key === key);
  const options = givable.map((one) => (
    <option key={one.key} value={one.key}>
      {role(one.key)}
    </option>
  ));

  const teamNames = new Map((whole.teams ?? []).map((team) => [team.slug, team.name]));
  const teamsOf = (one: Whole["members"][number]) =>
    (one.teams ?? []).flatMap((slug) => teamNames.get(slug) ?? []).join(", ");
  const shared = { t, busy, open, toggle, change };

  return shell(
    <>
      <section {...part("mv-profile-part")}>
        <h2 {...part("mv-profile-title")}>{t("Organization")}</h2>
        <Row
          action={can.manage ? (open === "edit" ? t("Cancel") : t("Edit")) : undefined}
          detail={whole.slug}
          onAction={() => toggle("edit")}
          open={open === "edit"}
          title={whole.name}
        >
          {open === "edit" && (
            <Fields
              busy={busy}
              label={t("Save")}
              onSend={(form) => change("", form, t("Organization saved."))}
            >
              <div {...part("mv-user mv-profile-picture")}>
                <Avatar key={whole.image_url} label={whole.name} url={whole.image_url} />
              </div>
              <Field
                autoFocus
                defaultValue={whole.name}
                label={t("Name")}
                maxLength={64}
                name="name"
                required
              />
              <Field
                autoCapitalize="none"
                defaultValue={whole.slug}
                hint={t("Lowercase letters, numbers and dashes. Used in addresses.")}
                label={t("Short name")}
                maxLength={48}
                name="slug"
                required
              />
              <Field
                defaultValue={whole.image_url ?? ""}
                label={t("Picture address")}
                name="image_url"
                optional
                type="url"
              />
            </Fields>
          )}
        </Row>
      </section>

      <section {...part("mv-profile-part")}>
        <Heading
          action={
            can.manage_members ? (open === "invite" ? t("Cancel") : t("Invite people")) : undefined
          }
          onAction={() => toggle("invite")}
          open={open === "invite"}
          title={t("People")}
        />
        {open === "invite" && (
          <div {...part("mv-profile-body")}>
            <Fields
              busy={busy}
              label={t("Send invitations")}
              onSend={({ emails, role: given }) =>
                change<Invited>(
                  "/invitations",
                  {
                    emails: String(emails)
                      .split(/[\s,;]+/)
                      .filter(Boolean),
                    role: given,
                  },
                  (answer) => outcome(answer, t),
                )
              }
            >
              <Field
                autoCapitalize="none"
                autoFocus
                hint={t("Separate several with commas.")}
                label={t("Email addresses")}
                name="emails"
                required
              />
              <label {...part("mv-form-field")}>
                <span {...part("mv-form-label")}>{t("Role")}</span>
                <select
                  {...part("mv-form-input")}
                  defaultValue={mayGive("member") ? "member" : undefined}
                  name="role"
                >
                  {options}
                </select>
              </label>
            </Fields>
          </div>
        )}
        {(whole.total_members > 10 || query) && (
          <input
            aria-label={t("Search people")}
            {...part("mv-form-input mv-org-search")}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("Search people")}
            type="search"
            value={query}
          />
        )}
        {whole.members.map((one) => {
          const name = one.name || one.email || t("Someone");
          const me = one.user_id === userId;
          const editable = can.manage_members && !me && mayGive(one.role);
          return (
            <div key={one.user_id} {...part("mv-profile-row mv-profile-line")}>
              <div {...part("mv-user mv-org-person")}>
                <Avatar key={one.image_url} label={name} url={one.image_url} />
                <div {...part("mv-profile-text")}>
                  <div {...part("mv-profile-name")}>
                    {name}
                    {me && <span {...part("mv-profile-detail")}> {t("(you)")}</span>}
                  </div>
                  {one.email !== name && <div {...part("mv-profile-detail")}>{one.email}</div>}
                  {teamsOf(one) && <div {...part("mv-profile-detail")}>{teamsOf(one)}</div>}
                </div>
              </div>
              {editable ? (
                <div {...part("mv-org-actions")}>
                  <select
                    aria-label={t("Role of {name}", { name })}
                    {...part("mv-form-input mv-org-role")}
                    disabled={busy}
                    onChange={(event) =>
                      void change(
                        `/members/${one.user_id}/role`,
                        { role: event.target.value },
                        t("Role changed."),
                      )
                    }
                    value={one.role}
                  >
                    {options}
                  </select>
                  <button
                    aria-label={t("Remove {name}", { name })}
                    {...part("mv-form-link")}
                    disabled={busy}
                    onClick={() => {
                      const sure = t("Remove {name} from this organization?", { name });
                      if (window.confirm(sure))
                        void change(
                          `/members/${one.user_id}/remove`,
                          {},
                          t("{name} was removed.", { name }),
                        );
                    }}
                    type="button"
                  >
                    {t("Remove")}
                  </button>
                </div>
              ) : (
                <span {...part("mv-profile-detail")}>{role(one.role)}</span>
              )}
            </div>
          );
        })}
        {whole.members.length === 0 && (
          <p {...part("mv-form-lede mv-org-none")}>{t("Nobody by that name.")}</p>
        )}
        {!query && whole.total_members > whole.members.length && (
          <p {...part("mv-form-lede mv-org-none")}>
            {t("The first {count} of {total}. Search for anyone else.", {
              count: whole.members.length,
              total: whole.total_members,
            })}
          </p>
        )}
      </section>

      {whole.invitations.length > 0 && (
        <section {...part("mv-profile-part")}>
          <h2 {...part("mv-profile-title")}>{t("Invited")}</h2>
          {whole.invitations.map((one) => (
            <Row
              action={t("Take back")}
              busy={busy}
              detail={role(one.role)}
              key={one.id}
              onAction={() =>
                void change(`/invitations/${one.id}/remove`, {}, t("Invitation taken back."))
              }
              title={one.email}
            />
          ))}
        </section>
      )}

      {whole.teams && (
        <Teams
          {...shared}
          manages={can.manage_teams ?? false}
          members={whole.members.map((one) => ({ ...one, teams: one.teams ?? [] }))}
          more={whole.total_members > whole.members.length || !!query}
          teams={whole.teams}
        />
      )}
      {whole.domains && (
        <Domains
          {...shared}
          domains={whole.domains}
          mayGive={mayGive}
          options={options}
          roleName={role}
        />
      )}

      <section {...part("mv-profile-part")}>
        <Row
          action={t("Leave")}
          busy={busy}
          detail={t("You need a new invitation to come back.")}
          onAction={() => {
            if (window.confirm(t("Leave {name}?", { name: whole.name })))
              void change("/leave", {}, t("You left {name}.", { name: whole.name }), "leave");
          }}
          title={t("Leave organization")}
        />
        {can.delete && (
          <Row
            action={open === "delete" ? t("Cancel") : t("Delete")}
            detail={t("For everyone in it, for good.")}
            onAction={() => toggle("delete")}
            open={open === "delete"}
            title={t("Delete organization")}
          >
            {open === "delete" && (
              <Fields
                busy={busy}
                label={t("Delete organization")}
                onSend={(form) =>
                  change("/delete", form, t("{name} was deleted.", { name: whole.name }), "leave")
                }
              >
                <Field
                  autoComplete="off"
                  autoFocus
                  label={t("Type {word} to confirm", { word: whole.name })}
                  name="confirm"
                  required
                />
              </Fields>
            )}
          </Row>
        )}
      </section>
    </>,
  );
}

/** What happened shows at the top, which may be out of view. */
const seen = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: "nearest" });

interface Invited {
  invited: string[];
  skipped: { email: string; reason: string }[];
}

/** Who was invited, and who wasn't and why. */
function outcome(
  { invited, skipped }: Invited,
  t: (english: string, values?: Record<string, string | number>) => string,
): string {
  const sent = invited.length ? [t("Invited: {emails}.", { emails: invited.join(", ") })] : [];
  return [...sent, ...skipped.map((one) => `${one.email}: ${t(one.reason)}`)].join(" ");
}

// On top of the user profile's, which it shares its look with.
const CSS = `
.mv-profile .mv-org-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; }
.mv-profile .mv-org-person { --mv-size: 36px; display: flex; align-items: center; gap: 12px; min-width: 0; }
.mv-profile .mv-org-person .mv-user-avatar {
  display: inline-grid; place-items: center; flex: none; overflow: hidden; width: 36px; height: 36px;
  border-radius: 50%; background: var(--mv-form-accent); color: var(--mv-form-accent-text);
  font-size: 14px; font-weight: 600;
}
.mv-profile .mv-org-person img { width: 100%; height: 100%; object-fit: cover; }
.mv-profile .mv-org-actions { display: flex; align-items: center; gap: 14px; flex: none; }
.mv-profile .mv-org-role { width: auto; min-height: 36px; padding: 5px 10px; font-size: 14px; }
.mv-profile select.mv-form-input { appearance: auto; }
.mv-profile .mv-org-search { margin-bottom: 14px; }
.mv-profile .mv-org-none { padding-block: 14px; }
@media (max-width: 480px) {
  .mv-profile .mv-org-actions { flex-direction: column; align-items: flex-end; gap: 6px; }
}
`;
