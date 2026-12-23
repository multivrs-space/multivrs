import {
  Directive,
  effect,
  inject,
  input,
  TemplateRef,
  untracked,
  ViewContainerRef,
} from "@angular/core";
import type { SessionState } from "@multivrs/js";
import { injectAuth, injectMultivrs } from "./provide";

/** Show one template or the other, or neither, as this changes. */
function showWhile(
  which: () => boolean | null,
  otherwise: () => TemplateRef<unknown> | undefined = () => undefined,
) {
  const template = inject<TemplateRef<unknown>>(TemplateRef);
  const view = inject(ViewContainerRef);
  let shown: TemplateRef<unknown> | undefined;
  effect(() => {
    const allowed = which();
    const next = allowed === null ? undefined : allowed ? template : otherwise();
    if (next === shown) return;
    shown = next;
    untracked(() => {
      view.clear();
      if (next) view.createEmbeddedView(next);
    });
  });
}

/** `<div *mvSignedIn>`: only for signed-in people, once that's known. */
@Directive({ selector: "[mvSignedIn]" })
export class SignedIn {
  constructor() {
    const auth = injectAuth();
    showWhile(() => auth.isLoaded() && auth.isSignedIn());
  }
}

/** `<div *mvSignedOut>`: only for signed-out people, once that's known. */
@Directive({ selector: "[mvSignedOut]" })
export class SignedOut {
  constructor() {
    const auth = injectAuth();
    showWhile(() => auth.isLoaded() && !auth.isSignedIn());
  }
}

/** What someone has to have, to see something. */
export interface Allowed {
  /** Their role in the organization they're working in, such as `admin`. */
  role?: string;
  /** What that role has to allow, such as `invoices:write`. */
  permission?: string;
  /** The short name of a team they're in there, such as `design`. */
  team?: string;
  /** Anything else to ask of the session. */
  condition?: (session: SessionState) => boolean;
  /** Whether guests, who have no account yet, count. Default: true. */
  guests?: boolean;
}

/**
 * `<div *mvProtect="{ role: 'admin' }; else noEntry">`: only for signed-in
 * people who pass. It hides things; your server still has to check.
 */
@Directive({ selector: "[mvProtect]" })
export class Protect {
  readonly mvProtect = input<Allowed | "">("");
  readonly mvProtectElse = input<TemplateRef<unknown>>();

  constructor() {
    const multivrs = injectMultivrs();
    const auth = injectAuth();
    showWhile(
      () => {
        if (!auth.isLoaded()) return null;
        const { condition, guests = true, permission, role, team } = this.mvProtect() || {};
        return (
          auth.isSignedIn() &&
          (guests || !auth.isGuest()) &&
          ((!role && !permission && !team) || auth.has({ permission, role, team })) &&
          (condition?.(multivrs.session) ?? true)
        );
      },
      () => this.mvProtectElse(),
    );
  }
}

/** `<button mvSignInButton>Sign in</button>`: opens your sign-in page. */
@Directive({ host: { "(click)": "press()" }, selector: "[mvSignInButton]" })
export class SignInButton {
  /** Where to land after signing in. Default: the page they're on. */
  readonly returnTo = input<string>();
  private readonly multivrs = injectMultivrs();

  protected press() {
    void this.multivrs.signIn({ returnTo: this.returnTo() });
  }
}

/** `<button mvSignUpButton>Join</button>`: opens your sign-up page. */
@Directive({ host: { "(click)": "press()" }, selector: "[mvSignUpButton]" })
export class SignUpButton {
  /** Where to land afterwards. Default: the page they're on. */
  readonly returnTo = input<string>();
  private readonly multivrs = injectMultivrs();

  protected press() {
    void this.multivrs.signUp({ returnTo: this.returnTo() });
  }
}

/** `<button mvSignOutButton>Sign out</button>` */
@Directive({ host: { "(click)": "press()" }, selector: "[mvSignOutButton]" })
export class SignOutButton {
  /** Where to go afterwards. */
  readonly redirectTo = input<string>();
  private readonly multivrs = injectMultivrs();

  protected press() {
    void this.multivrs.signOut({ redirectTo: this.redirectTo() });
  }
}
