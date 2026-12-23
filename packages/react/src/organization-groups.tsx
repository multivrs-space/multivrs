"use client";

import type { ReactNode } from "react";
import { usePart } from "./appearance";
import { Field, Fields } from "./sign-in";
import { Row } from "./user-profile";
import type { Say } from "./words";

export interface Team {
  id: string;
  slug: string;
  name: string;
  members: number;
}

export interface EmailDomain {
  id: string;
  domain: string;
  mode: "join" | "suggest";
  role: string;
  verified_at: string | null;
  record: { type: string; name: string; value: string } | null;
}

/** What both parts of the organization's page share with the rest of it. */
interface Part {
  t: Say;
  busy: boolean;
  /** The row that's open. */
  open: string | null;
  toggle(row: string): void;
  /** `stay` leaves the open row open. */
  change(
    path: string,
    body: Record<string, unknown>,
    done: string,
    after?: "leave" | "stay",
  ): Promise<void>;
}

/** A part's title, with a way to add to it. */
export function Heading({
  title,
  action,
  open,
  onAction,
}: {
  title: string;
  action?: string;
  open?: boolean;
  onAction?(): void;
}) {
  const part = usePart();
  return (
    <div {...part("mv-org-heading")}>
      <h2 {...part("mv-profile-title")}>{title}</h2>
      {action && (
        <button aria-expanded={open} {...part("mv-form-link")} onClick={onAction} type="button">
          {action}
        </button>
      )}
    </div>
  );
}

/** Teams, and who is in each. Everyone sees them; some can change them. */
export function Teams({
  teams,
  members,
  more,
  manages,
  t,
  busy,
  open,
  toggle,
  change,
}: Part & {
  teams: Team[];
  members: { user_id: string; email: string | null; name: string | null; teams: string[] }[];
  /** There are people who aren't in `members`. */
  more: boolean;
  manages: boolean;
}) {
  const part = usePart();
  if (!teams.length && !manages) return null;
  const adding = open === "team";
  return (
    <section {...part("mv-profile-part")}>
      <Heading
        action={manages ? (adding ? t("Cancel") : t("New team")) : undefined}
        onAction={() => toggle("team")}
        open={adding}
        title={t("Teams")}
      />
      {adding && (
        <div {...part("mv-profile-body")}>
          <Fields
            busy={busy}
            label={t("Create team")}
            onSend={({ name }) =>
              change("/teams", { name }, t("{name} was created.", { name: String(name) }))
            }
          >
            <Field autoFocus label={t("Name")} maxLength={64} name="name" required />
          </Fields>
        </div>
      )}
      {teams.map((team) => {
        const row = `team ${team.id}`;
        const shown = open === row;
        const people =
          team.members === 1 ? t("1 person") : t("{count} people", { count: team.members });
        return (
          <Row
            action={manages ? (shown ? t("Close") : t("Edit")) : undefined}
            detail={people}
            key={team.id}
            onAction={() => toggle(row)}
            open={shown}
            title={team.name}
          >
            {shown && (
              <>
                <fieldset {...part("mv-org-picks")}>
                  <legend {...part("mv-form-label")}>{t("Who is in it")}</legend>
                  {members.map((one) => (
                    <label key={one.user_id} {...part("mv-org-pick")}>
                      <input
                        checked={one.teams.includes(team.slug)}
                        disabled={busy}
                        onChange={(event) =>
                          void change(
                            `/teams/${team.id}/members`,
                            { user_id: one.user_id, inside: event.target.checked },
                            "",
                            "stay",
                          )
                        }
                        type="checkbox"
                      />
                      <span>{one.name || one.email || t("Someone")}</span>
                    </label>
                  ))}
                  {more && (
                    <p {...part("mv-form-hint")}>{t("Search under People to find anyone else.")}</p>
                  )}
                </fieldset>
                <Fields
                  busy={busy}
                  label={t("Save")}
                  onSend={({ name }) => change(`/teams/${team.id}`, { name }, t("Team saved."))}
                >
                  <Field
                    defaultValue={team.name}
                    label={t("Name")}
                    maxLength={64}
                    name="name"
                    required
                  />
                </Fields>
                <button
                  {...part("mv-form-link mv-org-below")}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(t("Delete {name}?", { name: team.name })))
                      void change(
                        `/teams/${team.id}/remove`,
                        {},
                        t("{name} was deleted.", { name: team.name }),
                      );
                  }}
                  type="button"
                >
                  {t("Delete team")}
                </button>
              </>
            )}
          </Row>
        );
      })}
      {!teams.length && !adding && (
        <p {...part("mv-form-lede mv-org-none")}>{t("No teams yet.")}</p>
      )}
    </section>
  );
}

/** Email domains whose people can join by themselves. */
export function Domains({
  domains,
  roleName,
  options,
  mayGive,
  t,
  busy,
  open,
  toggle,
  change,
}: Part & {
  domains: EmailDomain[];
  roleName(key: string): string;
  /** The roles they can give, as `<option>`s. */
  options: ReactNode;
  mayGive(key: string): boolean;
}) {
  const part = usePart();
  const adding = open === "domain";
  const how = {
    join: t("People with this address join when they sign in"),
    suggest: t("People with this address are offered to join"),
  };
  const choices = (one?: EmailDomain) => (
    <>
      <label {...part("mv-form-field")}>
        <span {...part("mv-form-label")}>{t("What happens")}</span>
        <select {...part("mv-form-input")} defaultValue={one?.mode ?? "suggest"} name="mode">
          <option value="suggest">{how.suggest}</option>
          <option value="join">{how.join}</option>
        </select>
      </label>
      <label {...part("mv-form-field")}>
        <span {...part("mv-form-label")}>{t("Role")}</span>
        <select
          {...part("mv-form-input")}
          defaultValue={one?.role ?? (mayGive("member") ? "member" : undefined)}
          name="role"
        >
          {options}
        </select>
      </label>
    </>
  );
  return (
    <section {...part("mv-profile-part")}>
      <Heading
        action={adding ? t("Cancel") : t("Add a domain")}
        onAction={() => toggle("domain")}
        open={adding}
        title={t("Email domains")}
      />
      {adding && (
        <div {...part("mv-profile-body")}>
          <Fields
            busy={busy}
            label={t("Add")}
            onSend={(form) =>
              change("/domains", form, t("Now add its DNS record, then check it below."))
            }
          >
            <Field autoFocus hint="acme.com" label={t("Domain")} name="domain" required />
            {choices()}
          </Fields>
        </div>
      )}
      {domains.map((one) => {
        const row = `domain ${one.id}`;
        const shown = open === row;
        const state = one.verified_at ? how[one.mode] : t("Waiting for its DNS record");
        return (
          <Row
            action={shown ? t("Close") : t("Edit")}
            detail={`${state} · ${roleName(one.role)}`}
            key={one.id}
            onAction={() => toggle(row)}
            open={shown}
            title={one.domain}
          >
            {(shown || one.record) && (
              <>
                {one.record && (
                  <div {...part("mv-org-record")}>
                    <p {...part("mv-form-hint")}>
                      {t("Add this record where {domain} has its DNS, then check it.", {
                        domain: one.domain,
                      })}
                    </p>
                    <dl>
                      <dt>{t("Type")}</dt>
                      <dd>{one.record.type}</dd>
                      <dt>{t("Name")}</dt>
                      <dd>{one.record.name}</dd>
                      <dt>{t("Value")}</dt>
                      <dd>{one.record.value}</dd>
                    </dl>
                    <button
                      {...part("mv-form-link")}
                      disabled={busy}
                      onClick={() =>
                        void change(
                          `/domains/${one.id}/verify`,
                          {},
                          t("{name} is verified.", { name: one.domain }),
                        )
                      }
                      type="button"
                    >
                      {t("Check the record")}
                    </button>
                  </div>
                )}
                {shown && (
                  <>
                    <Fields
                      busy={busy}
                      label={t("Save")}
                      onSend={(form) => change(`/domains/${one.id}`, form, t("Domain saved."))}
                    >
                      {choices(one)}
                    </Fields>
                    <button
                      {...part("mv-form-link mv-org-below")}
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(t("Remove {name}?", { name: one.domain })))
                          void change(
                            `/domains/${one.id}/remove`,
                            {},
                            t("{name} was removed.", { name: one.domain }),
                          );
                      }}
                      type="button"
                    >
                      {t("Remove domain")}
                    </button>
                  </>
                )}
              </>
            )}
          </Row>
        );
      })}
      {!domains.length && !adding && (
        <p {...part("mv-form-lede mv-org-none")}>
          {t("Add your company's domain so its people can join without an invitation.")}
        </p>
      )}
    </section>
  );
}

export const GROUPS_CSS = `
.mv-profile .mv-org-picks {
  display: grid; gap: 10px; min-width: 0; max-height: 260px; margin: 0 0 18px; padding: 0; border: 0; overflow-y: auto;
}
.mv-profile .mv-org-pick { display: flex; align-items: center; gap: 10px; font-size: 15px; cursor: pointer; }
.mv-profile .mv-org-pick input { width: 16px; height: 16px; margin: 0; accent-color: var(--mv-form-accent); }
.mv-profile .mv-org-below { margin-top: 14px; }
.mv-profile .mv-org-record { margin-bottom: 18px; }
.mv-profile .mv-org-record dl {
  display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin: 10px 0 12px; font-size: 14px;
}
.mv-profile .mv-org-record dt { color: var(--mv-form-muted); }
.mv-profile .mv-org-record dd { margin: 0; font-family: ui-monospace, monospace; overflow-wrap: anywhere; user-select: all; }
`;
