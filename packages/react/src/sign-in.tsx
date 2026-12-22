"use client";

import {
  type CSSProperties,
  type FormEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { joinNow } from "./organizations";
import { useMultivrs, useSessionState } from "./provider";
import type { FlowResult, FlowStep, FormOptions, ProviderButton } from "./session";
import { FORM_CSS } from "./sign-in-styles";
import { useWords, withParts } from "./words";

interface FormProps {
  /**
   * Where to land once signed in. Default: the page that sent them here, or
   * `/`. A path on your site.
   */
  redirectTo?: string;
  /** Your own heading, in place of "Sign in to Acme". */
  title?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

export interface SignInProps extends FormProps {
  /** Your page with `<SignUp />` on it. Default: this form turns into it. */
  signUpUrl?: string;
}

export interface SignUpProps extends FormProps {
  /** Your page with `<SignIn />` on it. Default: this form turns into it. */
  signInUrl?: string;
}

/**
 * The sign-in form, on a page of yours. It offers what's turned on in your
 * Auth app: password, emailed codes, Google and other providers, two-factor and
 * forgotten passwords.
 *
 * It starts with the name, logo and colour from your dashboard. Change any of
 * it with CSS variables on it or anything around it: --mv-accent,
 * --mv-accent-text, --mv-background, --mv-text, --mv-muted, --mv-border,
 * --mv-danger and --mv-radius.
 */
export function SignIn({ signUpUrl, ...props }: SignInProps) {
  return <Form {...props} otherUrl={signUpUrl} start="sign-in" />;
}

/** The sign-up form, on a page of yours. See `<SignIn />`. */
export function SignUp({ signInUrl, ...props }: SignUpProps) {
  return <Form {...props} otherUrl={signInUrl} start="sign-up" />;
}

type Mode = "sign-in" | "sign-up";

type Screen =
  | { at: "start"; byCode?: boolean }
  /** `held` is the provider sign-in waiting for this address, if one is. */
  | { at: "code"; email: string; verifies: boolean; held?: string }
  | { at: "address"; step: string; provider: string; email: string }
  | { at: "link"; token: string; email: string }
  | { at: "terms"; step: string }
  | { at: "second"; step: string; backup: boolean }
  | { at: "set-up"; step: string; secret: string; qrSvg: string }
  | { at: "codes"; codes: string[]; onward: Screen | null }
  | { at: "forgot" }
  | { at: "reset"; email: string }
  | { at: "waiting" };

/** Only a path on this site, so a link can't send people elsewhere afterwards. */
export function landing(redirectTo: string | undefined, search: string): string {
  const wanted = redirectTo ?? new URLSearchParams(search).get("return_to") ?? "/";
  return /^\/(?![/\\])/.test(wanted) && !/[\\\p{Cc}]/u.test(wanted) ? wanted : "/";
}

/** One of the app's pages, told where they were heading before the other. */
export function withHeading(page: string, search: string): string {
  const heading = new URLSearchParams(search).get("return_to");
  if (!heading) return page;
  return `${page}${page.includes("?") ? "&" : "?"}return_to=${encodeURIComponent(heading)}`;
}

function Form({
  start,
  otherUrl,
  redirectTo,
  title,
  className,
  style,
}: FormProps & { start: Mode; otherUrl?: string }) {
  const { source } = useMultivrs();
  const { isLoaded, isSignedIn, isGuest } = useSessionState();
  const [options, setOptions] = useState<FormOptions | null>(null);
  const t = useWords(options?.phrases);
  const [unavailable, setUnavailable] = useState(false);
  const [mode, setMode] = useState<Mode>(start);
  const [screen, setScreen] = useState<Screen>({ at: "start" });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [inviteOver, setInviteOver] = useState(false);
  const left = useRef(false);
  // The server can't see the address, so this follows once in the browser.
  const [otherHref, setOtherHref] = useState(otherUrl);
  useEffect(() => {
    if (otherUrl) setOtherHref(withHeading(otherUrl, window.location.search));
  }, [otherUrl]);

  // A link from an email, taken out of the address bar as it's read.
  const link = useRef<string | null>(null);
  // Signed in, with something still to show them here.
  const staying = useRef(false);
  const follow = useRef<(result: FlowResult) => Promise<void>>(async () => undefined);
  const open = useRef<(token: string) => void>(() => undefined);

  const load = useCallback(() => {
    setUnavailable(false);
    const url = new URL(window.location.href);
    const invite = url.searchParams.get("invite") ?? undefined;
    if (url.searchParams.has("link")) {
      link.current = url.searchParams.get("link");
      url.searchParams.delete("link");
      window.history.replaceState(window.history.state, "", url);
    }
    source.form.options(invite).then(
      (found) => {
        setOptions(found);
        if (found.notice) setError(found.notice);
        if (found.invitedEmail) {
          // To an organization, it can be for someone who has an account.
          if (!found.invitedTo) setMode("sign-up");
          setEmail(found.invitedEmail);
        } else if (invite) setInviteOver(true);
        if (link.current) open.current(link.current);
        else if (found.next) void follow.current(found.next);
      },
      () => setUnavailable(true),
    );
  }, [source]);
  // Strict Mode mounts twice; asking once keeps the notice, which is read once.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    load();
  }, [load]);

  const leave = useCallback(() => {
    if (left.current) return;
    left.current = true;
    const go = () => window.location.assign(landing(redirectTo, window.location.search));
    // A slow network shouldn't keep them here; the next page finishes it.
    const longEnough = new Promise((done) => setTimeout(done, 4000));
    void Promise.race([joinNow(source), longEnough]).then(go);
  }, [redirectTo, source]);

  // Signed in already, so there's nothing to do here. Not when this is the
  // page they'd land on, or it would load over and over.
  useEffect(() => {
    // A guest is here for an account, and some people for one more.
    if (!isLoaded || !isSignedIn || isGuest || staying.current || link.current) return;
    const query = new URLSearchParams(window.location.search);
    if (query.has("add_account") || query.has("fresh")) return;
    const to = new URL(landing(redirectTo, window.location.search), window.location.href);
    if (to.pathname !== window.location.pathname) leave();
  }, [isLoaded, isSignedIn, isGuest, leave, redirectTo]);

  function go(next: Screen) {
    setScreen(next);
    setError(null);
    setNote(null);
  }

  /** Run one thing at a time, showing what went wrong. */
  async function run(name: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      await task();
    } catch (problem) {
      const code = (problem as { code?: string }).code;
      if (code === "expired") setScreen({ at: "start" });
      setError(
        code && problem instanceof Error
          ? problem.message
          : t("Couldn't reach the server. Check your connection and try again."),
      );
    } finally {
      setBusy(null);
    }
  }

  /** Where a step leaves them. Null when they're in. */
  async function after(result: FlowResult, then: () => Screen): Promise<Screen | null> {
    const step = result.step ?? "";
    switch (result.status) {
      case "signed_in":
        return null;
      case "second_factor":
        return { at: "second", step, backup: false };
      case "accept_terms":
        return { at: "terms", step };
      case "set_up_second_factor": {
        const found = await source.form.step("second-factor/start", { step });
        return { at: "set-up", step, secret: found.secret ?? "", qrSvg: found.qrSvg ?? "" };
      }
      case "needs_email":
        return {
          at: "address",
          step,
          provider: result.provider ?? "",
          email: result.email ?? "",
        };
      case "waiting":
        return { at: "waiting" };
      default:
        if (result.email) setEmail(result.email);
        return then();
    }
  }

  const send = (step: FlowStep, body: Record<string, unknown>, then: (r: FlowResult) => Screen) =>
    run(step, async () => {
      // They have backup codes to save before they go anywhere.
      if (step === "second-factor/confirm") staying.current = true;
      try {
        const heading = landing(redirectTo, window.location.search);
        const result = await source.form.step(step, body, heading);
        const next = await after(result, () => then(result));
        const codes = result.backupCodes;
        if (codes?.length) return go({ at: "codes", codes, onward: next });
        staying.current = false;
        if (next) go(next);
        else leave();
      } catch (problem) {
        staying.current = false;
        throw problem;
      }
    });

  follow.current = (result) =>
    run("next", async () => {
      const next = await after(result, () => ({ at: "start" }));
      if (next) go(next);
    });
  open.current = (token) =>
    void run("link", async () => {
      try {
        const found = await source.form.step("link", { token });
        if (!found.atOnce) return go({ at: "link", token, email: found.email ?? "" });
        const result = await source.form.step("link/open", { token });
        const next = await after(result, () => ({ at: "start" }));
        link.current = null;
        if (next) go(next);
        else leave();
      } catch (problem) {
        link.current = null;
        throw problem;
      }
    });

  const ready = options;
  const look = {
    ...style,
    ...(ready ? { "--mv-brand": ready.color, "--mv-brand-text": ready.ink } : {}),
  } as CSSProperties;
  const shell = (heading: ReactNode, lede: ReactNode, body: ReactNode) => (
    <div
      aria-busy={busy !== null || (!ready && !unavailable)}
      className={className ? `mv-form ${className}` : "mv-form"}
      style={look}
    >
      <style>{FORM_CSS}</style>
      <div className="mv-form-head">
        {ready?.logoUrl && <img alt="" className="mv-form-logo" src={ready.logoUrl} />}
        <h1 className="mv-form-title">{heading}</h1>
        {lede && <p className="mv-form-lede">{lede}</p>}
      </div>
      {error && (
        <p className="mv-form-error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="mv-form-note" role="status">
          {note}
        </p>
      )}
      {body}
      {ready && (ready.badge || ready.development) && (
        <div className="mv-form-foot">
          {ready.development && <span className="mv-form-dev">{t("Development")}</span>}
          {ready.badge && <span>{t("Secured by Multivrs")}</span>}
        </div>
      )}
    </div>
  );

  const signingUp = mode === "sign-up";
  const heading =
    title ??
    (signingUp
      ? t("Create your account")
      : ready
        ? t("Sign in to {app}", { app: ready.name })
        : t("Sign in"));

  if (unavailable) {
    return shell(
      title ?? t("Sign in"),
      null,
      <>
        <p className="mv-form-error" role="alert">
          {t("Sign-in isn't working right now. Try again in a moment.")}
        </p>
        <button className="mv-form-main" onClick={load} type="button">
          {t("Try again")}
        </button>
      </>,
    );
  }
  if (!ready) {
    return shell(
      heading,
      null,
      <div aria-hidden="true" className="mv-form-wait">
        <span />
        <span />
        <span />
      </div>,
    );
  }

  const documents = [
    ready.termsUrl && { label: t("Terms"), url: ready.termsUrl },
    ready.privacyUrl && { label: t("Privacy Policy"), url: ready.privacyUrl },
  ].filter((one) => !!one);
  const legal = (english: string) =>
    withParts(t(english, { app: ready.name }), {
      documents: documents.map(({ label, url }, at) => (
        <Fragment key={url}>
          {at > 0 && ` ${t("and")} `}
          <a href={url} rel="noopener" target="_blank">
            {label}
          </a>
        </Fragment>
      )),
    });

  const back = (
    <button className="mv-form-link" onClick={() => go({ at: "start" })} type="button">
      {signingUp ? t("Back to sign up") : t("Back to sign in")}
    </button>
  );

  if (screen.at === "link") {
    const { token } = screen;
    return shell(
      heading,
      withParts(t("Continue as {email}?"), { email: <strong>{screen.email}</strong> }),
      <Fields
        busy={busy === "link/open"}
        key="link"
        label={t("Continue")}
        links={
          <button
            className="mv-form-link"
            onClick={() => {
              link.current = null;
              go({ at: "start" });
            }}
            type="button"
          >
            {t("Back to sign in")}
          </button>
        }
        onSend={() => {
          link.current = null;
          return send("link/open", { token }, () => ({ at: "start" }));
        }}
      >
        {null}
      </Fields>,
    );
  }

  if (screen.at === "address") {
    const { step, provider } = screen;
    return shell(
      t("Your email"),
      t("{provider} didn't share a verified email. We'll send a code to the one you enter.", {
        provider,
      }),
      <Fields
        busy={busy === "provider/email"}
        key="address"
        label={t("Send code")}
        links={back}
        onSend={(form) =>
          send("provider/email", { step, email: form.email }, (r) => ({
            at: "code",
            email: r.email ?? String(form.email),
            verifies: false,
            held: step,
          }))
        }
      >
        <Field
          autoComplete="email"
          autoFocus
          defaultValue={screen.email}
          label={t("Email")}
          name="email"
          required
          type="email"
        />
      </Fields>,
    );
  }

  if (screen.at === "code") {
    const { held } = screen;
    const again = held ? "provider/email" : screen.verifies ? "email/resend" : "code";
    return shell(
      t("Check your email"),
      withParts(t("Enter the 6-digit code we sent to {email}."), {
        email: <strong>{screen.email}</strong>,
      }),
      <Fields
        links={
          <>
            <button
              className="mv-form-link"
              disabled={busy !== null}
              onClick={() =>
                run(again, async () => {
                  const heading = landing(redirectTo, window.location.search);
                  await source.form.step(again, { email: screen.email, step: held }, heading);
                  setNote(t("If a code was due, a new one is on its way."));
                })
              }
              type="button"
            >
              {t("Send a new code")}
            </button>
            {back}
          </>
        }
        busy={busy === "code/verify" || busy === "email/verify" || busy === "provider/verify"}
        key={`code ${screen.email}`}
        label={t("Continue")}
        onSend={(form) =>
          send(
            held ? "provider/verify" : screen.verifies ? "email/verify" : "code/verify",
            { email: screen.email, code: form.code, step: held },
            () => screen,
          )
        }
      >
        <Code />
      </Fields>,
    );
  }

  if (screen.at === "terms") {
    const { step } = screen;
    return shell(
      t("One more thing"),
      legal("To use {app}, agree to the {documents}."),
      <Fields
        busy={busy === "terms"}
        key="terms"
        label={t("Agree and continue")}
        links={back}
        onSend={() => send("terms", { step }, () => screen)}
      >
        {null}
      </Fields>,
    );
  }

  if (screen.at === "second") {
    const { step, backup } = screen;
    return shell(
      t("Two-factor sign-in"),
      backup
        ? t("Enter one of the backup codes you saved. Each works once.")
        : t("Enter the 6-digit code from your authenticator app."),
      <Fields
        links={
          <>
            <button
              className="mv-form-link"
              onClick={() => go({ at: "second", step, backup: !backup })}
              type="button"
            >
              {backup ? t("Use your authenticator app") : t("Use a backup code")}
            </button>
            {back}
          </>
        }
        busy={busy === "second-factor"}
        key={backup ? "backup" : "app"}
        label={t("Continue")}
        onSend={(form) => send("second-factor", { step, backup, code: form.code }, () => screen)}
      >
        {backup ? (
          <Field autoComplete="off" autoFocus label={t("Backup code")} name="code" required />
        ) : (
          <Code />
        )}
      </Fields>,
    );
  }

  if (screen.at === "set-up") {
    const { step } = screen;
    return shell(
      t("Set up two-factor"),
      t("Scan this with your authenticator app, then enter the code it shows."),
      <Fields
        busy={busy === "second-factor/confirm"}
        key="set-up"
        label={t("Turn on")}
        links={back}
        onSend={(form) => send("second-factor/confirm", { step, code: form.code }, () => screen)}
      >
        <Scan qrSvg={screen.qrSvg} secret={screen.secret} />
        <Code />
      </Fields>,
    );
  }

  if (screen.at === "codes") {
    const { codes, onward } = screen;
    return shell(
      t("Save your backup codes"),
      t("Save these backup codes somewhere safe. Each signs you in once, without your phone."),
      <>
        <BackupCodes codes={codes} />
        <button
          className="mv-form-main"
          onClick={() => {
            staying.current = false;
            if (onward) go(onward);
            else leave();
          }}
          type="button"
        >
          {t("I've saved them")}
        </button>
      </>,
    );
  }

  if (screen.at === "forgot") {
    return shell(
      t("Reset your password"),
      t("We'll email you a code to choose a new one."),
      <Fields
        links={back}
        busy={busy === "forgot"}
        key="forgot"
        label={t("Send code")}
        onSend={(form) =>
          send("forgot", { email: form.email }, (r) => ({
            at: "reset",
            email: r.email ?? String(form.email),
          }))
        }
      >
        <Field
          autoComplete="email"
          autoFocus
          defaultValue={email}
          label={t("Email")}
          name="email"
          required
          type="email"
        />
      </Fields>,
    );
  }

  if (screen.at === "reset") {
    return shell(
      t("Choose a new password"),
      withParts(t("If {email} has an account, a code is on its way there."), {
        email: <strong>{screen.email}</strong>,
      }),
      <Fields
        links={back}
        busy={busy === "reset"}
        key="reset"
        label={t("Save and sign in")}
        onSend={(form) =>
          send(
            "reset",
            { email: screen.email, code: form.code, password: form.password },
            () => screen,
          )
        }
      >
        <Code />
        <Password isNew min={ready.minPasswordLength} label={t("New password")} />
      </Fields>,
    );
  }

  if (screen.at === "waiting") {
    return shell(
      t("You're on the list"),
      t("We'll email you when it's your turn. If you already have an account, check your inbox."),
      null,
    );
  }

  // ------------------------------------------------------------ the first screen

  const other = signingUp
    ? t("Sign in")
    : ready.waitlist
      ? t("Join the waitlist")
      : t("Create an account");
  const swap = (
    <p className="mv-form-swap">
      {signingUp ? t("Already have an account?") : t("New to {app}?", { app: ready.name })}{" "}
      {otherUrl ? (
        <a className="mv-form-link" href={otherHref}>
          {other}
        </a>
      ) : (
        <button
          className="mv-form-link"
          onClick={() => {
            setMode(signingUp ? "sign-in" : "sign-up");
            go({ at: "start" });
          }}
          type="button"
        >
          {other}
        </button>
      )}
    </p>
  );

  if (signingUp && ready.waitlist && !ready.invitedEmail) {
    return shell(
      title ?? t("Join the {app} waitlist", { app: ready.name }),
      t("Leave your email and we'll let you know when you can sign up."),
      <>
        <Fields
          busy={busy === "waitlist"}
          key="waitlist"
          label={t("Join the waitlist")}
          onSend={(form) => send("waitlist", { email: form.email }, () => ({ at: "waiting" }))}
        >
          <Field
            autoComplete="email"
            defaultValue={email}
            label={t("Email")}
            name="email"
            required
            type="email"
          />
        </Fields>
        {swap}
      </>,
    );
  }

  const byCode = ready.emailCode && (!ready.password || !!screen.byCode);
  const usernames = ready.username && ready.password && !byCode && !signingUp;
  const typed = ready.password || ready.emailCode;
  return shell(
    heading,
    ready.invitedTo
      ? withParts(t("You've been invited to join {organization}."), {
          organization: <strong>{ready.invitedTo}</strong>,
        })
      : signingUp && ready.invitedEmail
        ? withParts(t("You're invited. Use {email} to join."), {
            email: <strong>{ready.invitedEmail}</strong>,
          })
        : null,
    <>
      {inviteOver && (
        <p className="mv-form-note" role="status">
          {t("That invitation has expired or was already used. Ask for a new one.")}
        </p>
      )}
      {ready.providerButtons.length > 0 && (
        <div className="mv-form-providers">
          {ready.providerButtons.map((provider) => (
            <button
              className="mv-form-provider"
              disabled={busy !== null}
              key={provider.id}
              onClick={() =>
                run(provider.id, () =>
                  source.form.provider(provider.id, landing(redirectTo, window.location.search)),
                )
              }
              type="button"
            >
              <Mark provider={provider} />
              {t("Continue with {provider}", { provider: provider.label })}
            </button>
          ))}
        </div>
      )}
      {ready.providerButtons.length > 0 && typed && <div className="mv-form-or">{t("or")}</div>}
      {typed && (
        <Fields
          busy={busy === "password" || busy === "code" || busy === "sign-up"}
          key={`${mode} ${byCode}`}
          label={t(byCode ? "Email me a code" : signingUp ? "Create account" : "Sign in")}
          onSend={(form) => {
            const who = String(form.email ?? "");
            setEmail(who);
            if (byCode)
              return send("code", { email: who }, (r) => ({
                at: "code",
                email: r.email ?? who,
                verifies: false,
              }));
            const verify = (r: FlowResult): Screen => ({
              at: "code",
              email: r.email ?? who,
              verifies: true,
            });
            return signingUp
              ? send("sign-up", { ...form, accepts_terms: !!form.accepts_terms }, verify)
              : send("password", { identifier: who, password: form.password }, verify);
          }}
        >
          {signingUp && !byCode && (
            <Field autoComplete="name" label={t("Name")} name="name" optional />
          )}
          {signingUp && !byCode && ready.username && (
            <Field autoComplete="username" label={t("Username")} name="username" required />
          )}
          <Field
            autoComplete={signingUp ? "email" : "username"}
            defaultValue={email}
            label={usernames ? t("Email or username") : t("Email")}
            name="email"
            required
            type={usernames ? "text" : "email"}
          />
          {!byCode && (
            <Password
              aside={
                !signingUp && (
                  <button
                    className="mv-form-link"
                    onClick={(event) => {
                      const typedEmail = event.currentTarget.form?.elements.namedItem("email");
                      if (typedEmail instanceof HTMLInputElement) setEmail(typedEmail.value);
                      go({ at: "forgot" });
                    }}
                    type="button"
                  >
                    {t("Forgot password?")}
                  </button>
                )
              }
              isNew={signingUp}
              label={t("Password")}
              min={ready.minPasswordLength}
            />
          )}
          {signingUp && !byCode && ready.termsRequired && (
            <label className="mv-form-check">
              <input name="accepts_terms" required type="checkbox" value="1" />
              <span>{legal("I agree to the {documents}")}</span>
            </label>
          )}
        </Fields>
      )}
      {ready.password && ready.emailCode && (
        <button
          className="mv-form-link mv-form-center"
          onClick={() => go({ at: "start", byCode: !byCode })}
          type="button"
        >
          {byCode ? t("Use a password instead") : t("Email me a code instead")}
        </button>
      )}
      {ready.guest && !isGuest && (
        <button
          className="mv-form-link mv-form-center"
          disabled={busy !== null}
          onClick={() => void send("guest", {}, () => screen)}
          type="button"
        >
          {t("Continue as a guest")}
        </button>
      )}
      {swap}
      {documents.length > 0 && !(signingUp && !byCode && ready.termsRequired) && (
        <p className="mv-form-legal">{legal("By continuing, you agree to the {documents}.")}</p>
      )}
    </>,
  );
}

// ---------------------------------------------------------------- parts

export function Fields({
  children,
  label,
  busy,
  links,
  onSend,
}: {
  children: ReactNode;
  /** Other ways on, under the button. */
  links?: ReactNode;
  label: string;
  busy: boolean;
  onSend(values: Record<string, unknown>): Promise<void>;
}) {
  const t = useWords();
  return (
    <form
      className="mv-form-fields"
      // Never in the address bar, even if the page's script didn't load.
      method="post"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void onSend(Object.fromEntries(new FormData(event.currentTarget)));
      }}
    >
      {children}
      <button className="mv-form-main" disabled={busy} type="submit">
        {busy ? t("One moment…") : label}
      </button>
      {links && <div className="mv-form-links">{links}</div>}
    </form>
  );
}

type FieldProps = {
  label: string;
  name: string;
  aside?: ReactNode;
  hint?: string;
  optional?: boolean;
} & Pick<
  React.InputHTMLAttributes<HTMLInputElement>,
  | "autoCapitalize"
  | "autoComplete"
  | "autoFocus"
  | "defaultValue"
  | "inputMode"
  | "maxLength"
  | "minLength"
  | "pattern"
  | "required"
  | "title"
  | "type"
>;

export function Field({ label, aside, hint, optional, autoFocus, ...input }: FieldProps) {
  const id = useId();
  const t = useWords();
  const box = useRef<HTMLInputElement>(null);
  // A new step replaces the field they were in, so carry the focus over.
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  return (
    <div className="mv-form-field">
      <div className="mv-form-label">
        <label htmlFor={id}>{label}</label>
        {optional && <span className="mv-form-hint">{t("Optional")}</span>}
        {aside}
      </div>
      <input
        aria-describedby={hint ? `${id}-hint` : undefined}
        autoCapitalize="none"
        className="mv-form-input"
        id={id}
        ref={box}
        spellCheck={false}
        type="text"
        {...input}
      />
      {hint && (
        <p className="mv-form-hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
    </div>
  );
}

export function Password({
  label,
  min = 8,
  isNew,
  aside,
  name = "password",
}: {
  label: string;
  name?: string;
  min?: number;
  isNew?: boolean;
  aside?: ReactNode;
}) {
  const t = useWords();
  return (
    <Field
      aside={aside}
      autoComplete={isNew ? "new-password" : "current-password"}
      hint={isNew ? t("At least {count} characters.", { count: min }) : undefined}
      label={label}
      minLength={isNew ? min : undefined}
      name={name}
      required
      type="password"
    />
  );
}

/** The key for an authenticator app, to scan or to type. */
export function Scan({ qrSvg, secret }: { qrSvg: string; secret: string }) {
  const t = useWords();
  return (
    <>
      <img
        alt={t("QR code for your authenticator app")}
        className="mv-form-qr"
        src={`data:image/svg+xml,${encodeURIComponent(qrSvg)}`}
      />
      <p className="mv-form-hint">
        {t("Can't scan it? Enter this key instead:")} <code>{secret}</code>
      </p>
    </>
  );
}

export function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <ul className="mv-form-codes">
      {codes.map((code) => (
        <li key={code}>{code}</li>
      ))}
    </ul>
  );
}

export function Code() {
  const t = useWords();
  return (
    <Field
      autoComplete="one-time-code"
      autoFocus
      inputMode="numeric"
      label={t("Code")}
      maxLength={7}
      name="code"
      pattern="[0-9 ]*"
      required
      title={t("6 digits")}
    />
  );
}

export function Mark({ provider: { id, icon, iconUrl } }: { provider: ProviderButton }) {
  if (icon) {
    return (
      <svg aria-hidden="true" height="18" viewBox={icon.box} width="18">
        <path d={icon.path} fill={icon.color ?? "currentColor"} />
      </svg>
    );
  }
  if (iconUrl) return <img alt="" height="18" src={iconUrl} width="18" />;
  if (id !== "google" && id !== "github") return null;
  return id === "google" ? (
    <svg aria-hidden="true" height="18" viewBox="0 0 24 24" width="18">
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09a6.6 6.6 0 0 1 0-4.18V7.07H2.18a11 11 0 0 0 0 9.86l3.66-2.84Z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A11 11 0 0 0 2.18 7.07l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38Z"
        fill="#EA4335"
      />
    </svg>
  ) : (
    <svg aria-hidden="true" fill="currentColor" height="18" viewBox="0 0 24 24" width="18">
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.55v-2.1c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.35.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.13v3.16c0 .31.21.66.8.55A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  );
}
