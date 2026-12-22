"use client";

import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useMultivrs, useSessionState } from "./provider";
import type { FlowResult, FlowStep, FormOptions, Provider } from "./session";
import { FORM_CSS } from "./sign-in-styles";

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
 * Auth app: password, emailed codes, Google, GitHub, two-factor and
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
  | { at: "code"; email: string; verifies: boolean }
  | { at: "second"; step: string; backup: boolean }
  | { at: "set-up" }
  | { at: "forgot" }
  | { at: "reset"; email: string }
  | { at: "waiting" };

const PROVIDERS: Record<Provider, string> = { google: "Google", github: "GitHub" };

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
  const { isLoaded, isSignedIn } = useSessionState();
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [mode, setMode] = useState<Mode>(start);
  const [screen, setScreen] = useState<Screen>({ at: "start" });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const left = useRef(false);
  // The server can't see the address, so this follows once in the browser.
  const [otherHref, setOtherHref] = useState(otherUrl);
  useEffect(() => {
    if (otherUrl) setOtherHref(withHeading(otherUrl, window.location.search));
  }, [otherUrl]);

  const load = useCallback(() => {
    setUnavailable(false);
    source.form.options().then(
      (found) => {
        setOptions(found);
        if (found.notice) setError(found.notice);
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
    window.location.assign(landing(redirectTo, window.location.search));
  }, [redirectTo]);

  // Signed in already, so there's nothing to do here. Not when this is the
  // page they'd land on, or it would load over and over.
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    const to = new URL(landing(redirectTo, window.location.search), window.location.href);
    if (to.pathname !== window.location.pathname) leave();
  }, [isLoaded, isSignedIn, leave, redirectTo]);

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
          : "Couldn't reach the server. Check your connection and try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  const send = (step: FlowStep, body: Record<string, unknown>, then: (r: FlowResult) => Screen) =>
    run(step, async () => {
      const result = await source.form.step(step, body);
      if (result.status === "signed_in") return leave();
      if (result.status === "second_factor")
        return go({ at: "second", step: result.step ?? "", backup: false });
      if (result.status === "set_up_second_factor") return go({ at: "set-up" });
      if (result.status === "waiting") return go({ at: "waiting" });
      if (result.email) setEmail(result.email);
      go(then(result));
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
          {ready.development && <span className="mv-form-dev">Development</span>}
          {ready.badge && <span>Secured by Multivrs</span>}
        </div>
      )}
    </div>
  );

  const signingUp = mode === "sign-up";
  const app = ready ? ` to ${ready.name}` : "";
  const heading = title ?? (signingUp ? "Create your account" : `Sign in${app}`);

  if (unavailable) {
    return shell(
      title ?? "Sign in",
      null,
      <>
        <p className="mv-form-error" role="alert">
          Sign-in isn't working right now. Try again in a moment.
        </p>
        <button className="mv-form-main" onClick={load} type="button">
          Try again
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

  const back = (
    <button className="mv-form-link" onClick={() => go({ at: "start" })} type="button">
      {signingUp ? "Back to sign up" : "Back to sign in"}
    </button>
  );

  if (screen.at === "code") {
    const again = screen.verifies ? "email/resend" : "code";
    return shell(
      "Check your email",
      <>
        Enter the 6-digit code we sent to <strong>{screen.email}</strong>.
      </>,
      <Fields
        links={
          <>
            <button
              className="mv-form-link"
              disabled={busy !== null}
              onClick={() =>
                run(again, async () => {
                  await source.form.step(again, { email: screen.email });
                  setNote("If a code was due, a new one is on its way.");
                })
              }
              type="button"
            >
              Send a new code
            </button>
            {back}
          </>
        }
        busy={busy === "code/verify" || busy === "email/verify"}
        key={`code ${screen.email}`}
        label="Continue"
        onSend={(form) =>
          send(
            screen.verifies ? "email/verify" : "code/verify",
            { email: screen.email, code: form.code },
            () => screen,
          )
        }
      >
        <Code />
      </Fields>,
    );
  }

  if (screen.at === "second") {
    const { step, backup } = screen;
    return shell(
      "Two-factor sign-in",
      backup
        ? "Enter one of the backup codes you saved. Each works once."
        : "Enter the 6-digit code from your authenticator app.",
      <Fields
        links={
          <>
            <button
              className="mv-form-link"
              onClick={() => go({ at: "second", step, backup: !backup })}
              type="button"
            >
              {backup ? "Use your authenticator app" : "Use a backup code"}
            </button>
            {back}
          </>
        }
        busy={busy === "second-factor"}
        key={backup ? "backup" : "app"}
        label="Continue"
        onSend={(form) => send("second-factor", { step, backup, code: form.code }, () => screen)}
      >
        {backup ? (
          <Field autoComplete="off" autoFocus label="Backup code" name="code" required />
        ) : (
          <Code />
        )}
      </Fields>,
    );
  }

  if (screen.at === "set-up") {
    return shell(
      "Set up two-factor",
      `${ready.name} asks everyone for a second step when they sign in. You'll sign in once more to set yours up.`,
      <button
        className="mv-form-main"
        disabled={busy !== null}
        onClick={() =>
          run("hosted", () => source.form.hosted(landing(redirectTo, window.location.search)))
        }
        type="button"
      >
        Set it up
      </button>,
    );
  }

  if (screen.at === "forgot") {
    return shell(
      "Reset your password",
      "We'll email you a code to choose a new one.",
      <Fields
        links={back}
        busy={busy === "forgot"}
        key="forgot"
        label="Send code"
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
          label="Email"
          name="email"
          required
          type="email"
        />
      </Fields>,
    );
  }

  if (screen.at === "reset") {
    return shell(
      "Choose a new password",
      <>
        If <strong>{screen.email}</strong> has an account, a code is on its way there.
      </>,
      <Fields
        links={back}
        busy={busy === "reset"}
        key="reset"
        label="Save and sign in"
        onSend={(form) =>
          send(
            "reset",
            { email: screen.email, code: form.code, password: form.password },
            () => screen,
          )
        }
      >
        <Code />
        <Password isNew min={ready.minPasswordLength} label="New password" />
      </Fields>,
    );
  }

  if (screen.at === "waiting") {
    return shell(
      "You're on the list",
      "We'll email you when it's your turn. If you already have an account, check your inbox.",
      null,
    );
  }

  // ------------------------------------------------------------ the first screen

  const other = signingUp ? "Sign in" : ready.waitlist ? "Join the waitlist" : "Create an account";
  const swap = (
    <p className="mv-form-swap">
      {signingUp ? "Already have an account?" : `New to ${ready.name}?`}{" "}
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

  if (signingUp && ready.waitlist) {
    return shell(
      title ?? `Join the ${ready.name} waitlist`,
      "Leave your email and we'll let you know when you can sign up.",
      <>
        <Fields
          busy={busy === "waitlist"}
          key="waitlist"
          label="Join the waitlist"
          onSend={(form) => send("waitlist", { email: form.email }, () => ({ at: "waiting" }))}
        >
          <Field
            autoComplete="email"
            defaultValue={email}
            label="Email"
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
    null,
    <>
      {ready.providers.length > 0 && (
        <div className="mv-form-providers">
          {ready.providers.map((provider) => (
            <button
              className="mv-form-provider"
              disabled={busy !== null}
              key={provider}
              onClick={() =>
                run(provider, () =>
                  source.form.provider(provider, landing(redirectTo, window.location.search)),
                )
              }
              type="button"
            >
              <Mark provider={provider} />
              Continue with {PROVIDERS[provider]}
            </button>
          ))}
        </div>
      )}
      {ready.providers.length > 0 && typed && <div className="mv-form-or">or</div>}
      {typed && (
        <Fields
          busy={busy === "password" || busy === "code" || busy === "sign-up"}
          key={`${mode} ${byCode}`}
          label={byCode ? "Email me a code" : signingUp ? "Create account" : "Sign in"}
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
              ? send("sign-up", form, verify)
              : send("password", { identifier: who, password: form.password }, verify);
          }}
        >
          {signingUp && !byCode && <Field autoComplete="name" label="Name" name="name" optional />}
          {signingUp && !byCode && ready.username && (
            <Field autoComplete="username" label="Username" name="username" required />
          )}
          <Field
            autoComplete={signingUp ? "email" : "username"}
            defaultValue={email}
            label={usernames ? "Email or username" : "Email"}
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
                    Forgot password?
                  </button>
                )
              }
              isNew={signingUp}
              label="Password"
              min={ready.minPasswordLength}
            />
          )}
        </Fields>
      )}
      {ready.password && ready.emailCode && (
        <button
          className="mv-form-link mv-form-center"
          onClick={() => go({ at: "start", byCode: !byCode })}
          type="button"
        >
          {byCode ? "Use a password instead" : "Email me a code instead"}
        </button>
      )}
      {swap}
    </>,
  );
}

// ---------------------------------------------------------------- parts

function Fields({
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
        {busy ? "One moment…" : label}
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

function Field({ label, aside, hint, optional, autoFocus, ...input }: FieldProps) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  // A new step replaces the field they were in, so carry the focus over.
  useEffect(() => {
    if (autoFocus) box.current?.focus();
  }, [autoFocus]);
  return (
    <div className="mv-form-field">
      <div className="mv-form-label">
        <label htmlFor={id}>{label}</label>
        {optional && <span className="mv-form-hint">Optional</span>}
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

function Password({
  label,
  min,
  isNew,
  aside,
}: {
  label: string;
  min: number;
  isNew?: boolean;
  aside?: ReactNode;
}) {
  return (
    <Field
      aside={aside}
      autoComplete={isNew ? "new-password" : "current-password"}
      hint={isNew ? `At least ${min} characters.` : undefined}
      label={label}
      minLength={isNew ? min : undefined}
      name="password"
      required
      type="password"
    />
  );
}

function Code() {
  return (
    <Field
      autoComplete="one-time-code"
      autoFocus
      inputMode="numeric"
      label="Code"
      maxLength={7}
      name="code"
      pattern="[0-9 ]*"
      required
      title="6 digits"
    />
  );
}

function Mark({ provider }: { provider: Provider }) {
  return provider === "google" ? (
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
