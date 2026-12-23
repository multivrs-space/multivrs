import type { Appearance, ScreenAppearance, SessionSource } from "@multivrs/auth/browser";

interface Styled {
  /** How it looks, on top of what `createMultivrs` was told. */
  appearance?: ScreenAppearance;
  /** Your own class on the outermost element. */
  className?: string;
  /** CSS on it, such as `{ "--mv-accent": "#0a7" }`. */
  style?: Record<string, string | number>;
}

interface FormScreen extends Styled {
  /** Where to land once signed in: a path on your site. Default: where they came from. */
  redirectTo?: string;
  /** Your own heading, in place of "Sign in to Acme". */
  title?: string;
}

/** Every ready-made screen, and what each takes. */
export interface Screens {
  "sign-in": FormScreen & {
    /** Your sign-up page. Default: this form turns into it. */
    signUpUrl?: string;
  };
  "sign-up": FormScreen & {
    /** Your sign-in page. Default: this form turns into it. */
    signInUrl?: string;
  };
  "user-button": Styled & {
    /** Show their name beside the picture. */
    showName?: boolean;
    /** Your own links in the menu. */
    links?: { label: string; href: string }[];
    /** Let people sign in to several accounts and switch between them. */
    multipleAccounts?: boolean;
    /** Your page with the user profile on it. Default: it opens over the page. */
    userProfileUrl?: string;
    /** Where to go after signing out. */
    redirectTo?: string;
  };
  "user-profile": Styled & {
    /** Where to go once they've deleted their account. */
    redirectTo?: string;
  };
  "organization-switcher": Styled & {
    /** Leave out working in none of them, for apps that need one. */
    hidePersonal?: boolean;
    /** Your page with the organization profile on it. Default: it opens over the page. */
    organizationProfileUrl?: string;
    /** Your page with the form to make one. Default: it opens over the page. */
    createOrganizationUrl?: string;
  };
  "organization-profile": Styled;
  "create-organization": Styled & {
    /** Where to go once it's made. Default: they stay where they are. */
    redirectTo?: string;
    onCreated?: () => void;
  };
  "acting-banner": Styled & {
    /** Where to go when they stop, such as your admin page. */
    redirectTo?: string;
  };
  "google-one-tap": {
    /** Where to land once signed in. */
    redirectTo?: string;
  };
}

export type ScreenName = keyof Screens;

export interface ScreenSetup {
  source: SessionSource;
  appearance?: Appearance;
  language?: string;
  localization?: Record<string, string>;
}

/** One screen on the page. */
export interface Drawn {
  show(props: object): void;
  remove(): void;
}

export interface Shown<Name extends ScreenName> {
  /** Show it with other options. */
  update(options: Screens[Name]): void;
  /** Take it off the page. */
  remove(): void;
}

/** Put a screen inside an element of yours. */
export function showScreen<Name extends ScreenName>(
  name: Name,
  into: Element,
  options: Screens[Name],
  setup: ScreenSetup,
): Shown<Name> {
  let props: Screens[Name] = options;
  let drawn: Drawn | null = null;
  let removed = false;
  import("./ui").then(
    ({ draw }) => {
      if (removed) return;
      drawn = draw(name, into, setup);
      drawn.show(props);
    },
    (error) => console.error(`Multivrs: the ${name} screen didn't load.`, error),
  );
  return {
    update(next) {
      props = next;
      drawn?.show(next);
    },
    remove() {
      removed = true;
      drawn?.remove();
      drawn = null;
    },
  };
}
