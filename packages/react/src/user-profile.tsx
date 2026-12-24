"use client";

import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { type ScreenAppearance, useLook, usePart } from "./appearance";
import { makePasskey, passkeysWork } from "./passkeys";
import { useMultivrs, useSessionState } from "./provider";
import { BackupCodes, Code, Field, Fields, Password, Scan } from "./sign-in";
import { FORM_CSS } from "./sign-in-styles";
import { Avatar } from "./user-button";
import { PROFILE_CSS } from "./user-profile-styles";
import { useWords } from "./words";

export interface UserProfileProps {
  /** Where to go once they've deleted their account. A server app goes where its own setting says. */
  redirectTo?: string;
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/** What Auth says about them, at /v1/me. */
interface Account {
  user: {
    id: string;
    email: string | null;
    username: string | null;
    name: string | null;
    image_url: string | null;
  };
  username: boolean;
  password: { set: boolean; min_length: number } | null;
  /** What a change to how they sign in asks for. */
  proof: "none" | "password" | "sign_in";
  connected: { id: string; provider: string; label: string; email: string | null }[];
  providers: { id: string; label: string }[];
  passkeys: { id: string; name: string }[] | null;
  two_factor: { on: boolean; codes_left: number | null; required: boolean } | null;
  sessions: {
    id: string;
    device: string;
    ip: string | null;
    last_active_at: string;
    current: boolean;
  }[];
}

type Values = Record<string, unknown>;

/**
 * Their account, on a page of yours: name and picture, email, password,
 * two-factor, connected accounts, devices, and deleting it all. It offers
 * what's turned on in your Auth app, and takes the same CSS variables as
 * `<SignIn />`.
 */
export function UserProfile({ redirectTo, appearance, className, style }: UserProfileProps) {
  const { css, dressed, part, root } = useLook("userProfile", appearance);
  const { source } = useMultivrs();
  const { isLoaded, isSignedIn, isGuest } = useSessionState();
  const t = useWords();
  const [account, setAccount] = useState<Account | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; again?: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState<string | null>(null);
  const [setUp, setSetUp] = useState<{ secret: string; qr_svg: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  const failed = useCallback(
    (problem: unknown) => {
      const code = (problem as { code?: string }).code;
      setError({
        text:
          code && problem instanceof Error
            ? t(problem.message)
            : t("Couldn't reach the server. Check your connection and try again."),
        again: code === "sign_in_again",
      });
    },
    [t],
  );
  const load = useCallback(async () => setAccount(await source.account<Account>("")), [source]);

  const member = isLoaded && isSignedIn && !isGuest;
  const asked = useRef(false);
  useEffect(() => {
    if (!member || asked.current) return;
    asked.current = true;
    // Back from connecting an account.
    const url = new URL(window.location.href);
    const take = (name: string) => {
      const value = url.searchParams.get(name);
      url.searchParams.delete(name);
      return value;
    };
    const token = take("connect_token");
    const notice = take("connect_notice");
    const problem = take("connect_error");
    if (token || notice || problem) window.history.replaceState(window.history.state, "", url);
    if (notice) setNote(notice);
    if (problem) setError({ text: problem });
    if (!token) {
      load().catch(failed);
      return;
    }
    // Connected only now that we know who is signed in here.
    source
      .account<{ notice: string }>("/connect/finish", { token })
      .then((done) => setNote(done.notice), failed)
      .then(load)
      .catch(failed);
  }, [member, source, load, failed]);

  /** One change at a time, then what it left them with. */
  async function change<T>(
    path: string,
    body: Values,
    done: string | null,
    then?: (answer: T) => void,
  ) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const answer = await source.account<T>(path, body);
      if (then) then(answer);
      else setOpen(null);
      if (done) setNote(done);
      await Promise.all([load(), source.load()]);
    } catch (problem) {
      failed(problem);
    } finally {
      setBusy(false);
    }
  }

  async function addPasskey(form: Values) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const started = await source.account<{ token: string; options: unknown }>(
        "/passkeys/start",
        form,
      );
      const credential = await makePasskey(started.options);
      if (!credential) return;
      await source.account("/passkeys/finish", { token: started.token, credential });
      setOpen(null);
      setNote(t("Passkey added. Use it next time you sign in."));
      await load();
    } catch (problem) {
      failed(problem);
    } finally {
      setBusy(false);
    }
  }

  function toggle(row: string) {
    setOpen(open === row ? null : row);
    setError(null);
    setNote(null);
    setNewEmail(null);
    setSetUp(null);
    setCodes(null);
  }

  if (!isLoaded || !member) return null;
  const shell = (body: ReactNode) =>
    dressed(
      <div aria-busy={busy || !account} {...root("mv-form mv-profile", className, style)}>
        <style>{css(FORM_CSS + PROFILE_CSS)}</style>
        {error && (
          <div {...part("mv-form-error")} role="alert">
            {error.text}{" "}
            {error.again && (
              <button
                {...part("mv-form-link")}
                onClick={() => void source.signIn({ fresh: true })}
                type="button"
              >
                {t("Sign in again")}
              </button>
            )}
          </div>
        )}
        {note && (
          <p {...part("mv-form-note")} role="status">
            {note}
          </p>
        )}
        {body}
      </div>,
    );
  if (!account)
    return shell(
      error ? (
        <button
          {...part("mv-form-main")}
          onClick={() => {
            setError(null);
            load().catch(failed);
          }}
          type="button"
        >
          {t("Try again")}
        </button>
      ) : (
        <div aria-hidden="true" {...part("mv-form-wait")}>
          <span />
          <span />
          <span />
        </div>
      ),
    );

  const { user, two_factor: twoFactor } = account;
  const label = user.name || user.username || user.email;
  const currentPassword = (
    <Password key="current" label={t("Current password")} name="current_password" />
  );
  /** Changes that could lock them out ask for their password, or a fresh sign-in. */
  const proven = (form: ReactNode) =>
    account.proof === "sign_in" ? (
      <div {...part("mv-form-fields")}>
        <p {...part("mv-form-lede")}>
          {t("For your safety, sign in again before you change this.")}
        </p>
        <button
          {...part("mv-form-main")}
          onClick={() => void source.signIn({ fresh: true })}
          type="button"
        >
          {t("Sign in again")}
        </button>
      </div>
    ) : (
      form
    );
  const proof = account.proof === "password" && currentPassword;
  const row = (
    name: string,
    title: string,
    detail: ReactNode,
    action: string,
    body: () => ReactNode,
  ) => (
    <Row
      action={open === name ? t("Cancel") : action}
      detail={detail}
      key={name}
      onAction={() => toggle(name)}
      open={open === name}
      title={title}
    >
      {open === name && body()}
    </Row>
  );
  const when = (at: string) =>
    new Date(at).toLocaleString(source.language, { dateStyle: "medium", timeStyle: "short" });

  return shell(
    <>
      <section {...part("mv-profile-part")}>
        <h2 {...part("mv-profile-title")}>{t("Profile")}</h2>
        {row(
          "profile",
          label ?? t("Your account"),
          user.email !== label && user.email,
          t("Edit"),
          () => (
            <Fields
              busy={busy}
              label={t("Save")}
              onSend={(form) => change("/profile", form, t("Profile saved."))}
            >
              <div {...part("mv-user mv-profile-picture")}>
                <Avatar key={user.image_url} label={label} url={user.image_url} />
              </div>
              <Field
                autoComplete="name"
                autoFocus
                defaultValue={user.name ?? ""}
                label={t("Name")}
                maxLength={100}
                name="name"
              />
              <Field
                defaultValue={user.image_url ?? ""}
                label={t("Picture address")}
                name="image_url"
                optional
                type="url"
              />
            </Fields>
          ),
        )}
      </section>

      <section {...part("mv-profile-part")}>
        <h2 {...part("mv-profile-title")}>{t("Sign-in")}</h2>
        {row("email", t("Email"), user.email ?? t("Not set"), t("Change"), () =>
          newEmail ? (
            <Fields
              busy={busy}
              key="verify"
              label={t("Continue")}
              links={
                <button
                  {...part("mv-form-link")}
                  disabled={busy}
                  onClick={() =>
                    void change(
                      "/email/resend",
                      { email: newEmail },
                      t("A new code is on its way."),
                      () => undefined,
                    )
                  }
                  type="button"
                >
                  {t("Send a new code")}
                </button>
              }
              onSend={({ code }) =>
                change(
                  "/email/verify",
                  { email: newEmail, code },
                  t("Email changed. Other devices were signed out."),
                )
              }
            >
              <p {...part("mv-form-lede")}>
                {t("Enter the 6-digit code we sent to {email}.", { email: newEmail })}
              </p>
              <Code />
            </Fields>
          ) : (
            proven(
              <Fields
                busy={busy}
                label={t("Send code")}
                onSend={(form) =>
                  change<{ email: string }>("/email", form, null, ({ email }) => setNewEmail(email))
                }
              >
                <Field
                  autoComplete="email"
                  autoFocus
                  label={t("New email")}
                  name="email"
                  required
                  type="email"
                />
                {proof}
              </Fields>,
            )
          ),
        )}
        {account.username &&
          row(
            "username",
            t("Username"),
            user.username ?? t("Not set"),
            user.username ? t("Change") : t("Set"),
            () => (
              <Fields
                busy={busy}
                label={t("Save")}
                onSend={(form) => change("/username", form, t("Username saved."))}
              >
                <Field
                  autoComplete="username"
                  autoFocus
                  defaultValue={user.username ?? ""}
                  label={t("Username")}
                  name="username"
                  required
                />
              </Fields>
            ),
          )}
        {account.password &&
          row(
            "password",
            t("Password"),
            account.password.set ? t("On") : t("Not set"),
            account.password.set ? t("Change") : t("Set"),
            () => {
              const form = (
                <Fields
                  busy={busy}
                  label={t("Save")}
                  onSend={(sent) =>
                    change("/password", sent, t("Password saved. Other devices were signed out."))
                  }
                >
                  {account.password?.set && currentPassword}
                  <Password
                    isNew
                    label={t("New password")}
                    min={account.password?.min_length}
                    name="new_password"
                  />
                </Fields>
              );
              return account.password?.set ? form : proven(form);
            },
          )}
        {twoFactor &&
          row(
            "two-factor",
            t("Two-factor"),
            codes || !twoFactor.on
              ? twoFactor.on
                ? t("On")
                : t("A code from your phone, on top of how you sign in.")
              : t("On. {count} backup codes left.", { count: twoFactor.codes_left ?? 0 }),
            twoFactor.on ? t("Manage") : t("Set up"),
            () => twoFactorBody(twoFactor),
          )}
        {account.passkeys?.map((key) => (
          <Row
            action={t("Remove")}
            busy={busy}
            detail={t("Passkey")}
            key={key.id}
            onAction={() => void change(`/passkeys/${key.id}/remove`, {}, t("Passkey removed."))}
            title={key.name}
          />
        ))}
        {account.passkeys &&
          passkeysWork() &&
          (account.proof === "none" ? (
            <Row
              action={t("Add")}
              busy={busy}
              detail={t("Sign in with your fingerprint, face or screen lock.")}
              onAction={() => void addPasskey({})}
              title={t("Passkeys")}
            />
          ) : (
            row(
              "passkey",
              t("Passkeys"),
              t("Sign in with your fingerprint, face or screen lock."),
              t("Add"),
              () =>
                proven(
                  <Fields busy={busy} label={t("Add a passkey")} onSend={addPasskey}>
                    {proof}
                  </Fields>,
                ),
            )
          ))}
        {account.connected.map((way) => (
          <Row
            action={t("Disconnect")}
            busy={busy}
            detail={way.email}
            key={way.id}
            onAction={() => void change(`/identities/${way.id}/remove`, {}, t("Disconnected."))}
            title={way.label}
          />
        ))}
        {account.providers
          .filter((provider) => !account.connected.some((way) => way.provider === provider.id))
          .map((provider) => {
            const connect = (form: Values) =>
              change<{ url: string }>(
                "/connect",
                {
                  ...form,
                  provider: provider.id,
                  return_to: window.location.href,
                  in_app: true,
                },
                null,
                ({ url }) => window.location.assign(url),
              );
            if (account.proof === "none")
              return (
                <Row
                  action={t("Connect")}
                  busy={busy}
                  detail={t("Not connected")}
                  key={provider.id}
                  onAction={() => void connect({})}
                  title={provider.label}
                />
              );
            return row(
              `connect ${provider.id}`,
              provider.label,
              t("Not connected"),
              t("Connect"),
              () =>
                proven(
                  <Fields busy={busy} label={t("Connect")} onSend={connect}>
                    {proof}
                  </Fields>,
                ),
            );
          })}
      </section>

      <section {...part("mv-profile-part")}>
        <h2 {...part("mv-profile-title")}>{t("Devices")}</h2>
        {account.sessions.map((session) => (
          <Row
            action={session.current ? undefined : t("Sign out")}
            busy={busy}
            detail={
              session.current
                ? t("This device")
                : [when(session.last_active_at), session.ip].filter(Boolean).join(" · ")
            }
            key={session.id}
            onAction={() =>
              void change(`/sessions/${session.id}/end`, {}, t("That device was signed out."))
            }
            title={session.device}
          />
        ))}
        {account.sessions.length > 1 && (
          <button
            {...part("mv-form-link mv-profile-all")}
            disabled={busy}
            onClick={() =>
              void change("/sessions/end-others", {}, t("Other devices were signed out."))
            }
            type="button"
          >
            {t("Sign out other devices")}
          </button>
        )}
      </section>

      <section {...part("mv-profile-part")}>
        {row(
          "delete",
          t("Delete account"),
          t("Everything about you here goes, for good."),
          t("Delete"),
          () =>
            proven(
              <Fields
                busy={busy}
                label={t("Delete my account")}
                onSend={async (form) => {
                  if (busy) return;
                  setBusy(true);
                  setError(null);
                  try {
                    await source.account("/delete", form);
                    await source.signOut({ redirectTo });
                  } catch (problem) {
                    failed(problem);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Field
                  autoComplete="off"
                  autoFocus
                  label={t("Type {word} to confirm", { word: "delete" })}
                  name="confirm"
                  pattern="[Dd][Ee][Ll][Ee][Tt][Ee]"
                  required
                />
                {proof}
              </Fields>,
            ),
        )}
      </section>
    </>,
  );

  function twoFactorBody({ on, required }: { on: boolean; required: boolean }) {
    const show = ({ backup_codes }: { backup_codes: string[] }) => {
      setSetUp(null);
      setCodes(backup_codes);
    };
    if (codes)
      return (
        <div {...part("mv-form-fields")}>
          <p {...part("mv-form-lede")}>
            {t(
              "Save these backup codes somewhere safe. Each signs you in once, without your phone.",
            )}
          </p>
          <BackupCodes codes={codes} />
          <button {...part("mv-form-main")} onClick={() => toggle("two-factor")} type="button">
            {t("I've saved them")}
          </button>
        </div>
      );
    if (setUp)
      return (
        <Fields
          busy={busy}
          key="confirm"
          label={t("Turn on")}
          onSend={(form) => change("/two-factor/confirm", form, null, show)}
        >
          <p {...part("mv-form-lede")}>
            {t("Scan this with your authenticator app, then enter the code it shows.")}
          </p>
          <Scan qrSvg={setUp.qr_svg} secret={setUp.secret} />
          <Code />
        </Fields>
      );
    if (!on)
      return proven(
        <Fields
          busy={busy}
          key="start"
          label={t("Continue")}
          onSend={(form) =>
            change<{ secret: string; qr_svg: string }>("/two-factor/start", form, null, setSetUp)
          }
        >
          {proof}
        </Fields>,
      );
    return proven(
      <Fields
        busy={busy}
        key="codes"
        label={t("Get new backup codes")}
        links={
          !required && (
            <button
              {...part("mv-form-link")}
              disabled={busy}
              onClick={(event) => {
                const { form } = event.currentTarget;
                if (form?.reportValidity())
                  void change(
                    "/two-factor/off",
                    Object.fromEntries(new FormData(form)),
                    t("Two-factor is off."),
                  );
              }}
              type="button"
            >
              {t("Turn off two-factor")}
            </button>
          )
        }
        onSend={(form) => change("/two-factor/codes", form, null, show)}
      >
        {proof}
      </Fields>,
    );
  }
}

export function Row({
  title,
  detail,
  action,
  onAction,
  open,
  busy,
  children,
}: {
  title: string;
  detail?: ReactNode;
  action?: string;
  onAction(): void;
  open?: boolean;
  busy?: boolean;
  children?: ReactNode;
}) {
  const part = usePart();
  return (
    <div {...part("mv-profile-row")}>
      <div {...part("mv-profile-line")}>
        <div {...part("mv-profile-text")}>
          <div {...part("mv-profile-name")}>{title}</div>
          {detail && <div {...part("mv-profile-detail")}>{detail}</div>}
        </div>
        {action && (
          <button
            aria-expanded={open}
            aria-label={`${action}: ${title}`}
            {...part("mv-form-link")}
            disabled={busy}
            onClick={onAction}
            type="button"
          >
            {action}
          </button>
        )}
      </div>
      {children && <div {...part("mv-profile-body")}>{children}</div>}
    </div>
  );
}
