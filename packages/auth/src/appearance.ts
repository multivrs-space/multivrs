// How Multivrs's screens look, set in your code. The same in every framework.

/** A CSS colour, or one for light pages and one for dark. */
export type AppearanceColor = string | { light: string; dark: string };

/** The parts of a screen you can give classes or styles of your own. */
export type AppearancePart =
  // The outermost element of any screen.
  | "root"
  // Forms.
  | "header"
  | "logo"
  | "title"
  | "subtitle"
  | "error"
  | "notice"
  | "providers"
  | "providerButton"
  | "providerIcon"
  | "providerLabel"
  | "divider"
  | "fields"
  | "field"
  | "label"
  | "input"
  | "hint"
  | "checkbox"
  | "button"
  | "links"
  | "link"
  | "switch"
  | "legal"
  | "footer"
  | "qrCode"
  | "backupCodes"
  | "loading"
  // The page around the sign-in form, when it has a layout.
  | "page"
  | "pageMain"
  | "pageAside"
  | "pageImage"
  | "pageBrand"
  | "pageHeadline"
  | "pageTagline"
  | "pageLink"
  // The user button and the organization switcher.
  | "trigger"
  | "avatar"
  | "menu"
  | "menuHeader"
  | "menuItem"
  | "menuGroup"
  | "count"
  | "name"
  | "detail"
  | "dialog"
  | "dialogClose"
  // The user and organization profiles.
  | "section"
  | "sectionTitle"
  | "row"
  | "rowForm";

export type AppearanceTheme = "default" | "soft" | "sharp" | "paper" | "midnight" | "shadcn";

export interface AppearancePage {
  /**
   * `centered`: the form in the middle of the page. `split`: a picture and your
   * words beside it. `cover`: the form over a full-page picture.
   */
  layout: "centered" | "split" | "cover";
  /** The picture's address. Default: artwork drawn from your accent colour. */
  image?: string;
  /** Which side the picture is on, in `split`. Default: `left`. */
  imageSide?: "left" | "right";
  /** The big line over the picture, in `split`. */
  headline?: string;
  /** The line under it. */
  tagline?: string;
  /** Adds a link back to your site, such as `/`. */
  homeUrl?: string;
  /** Its words. Default: "Back to website". */
  homeLabel?: string;
}

/** How one screen looks. */
export interface ScreenAppearance {
  /** A ready-made look to start from. Everything else here goes on top of it. */
  theme?: AppearanceTheme;
  /**
   * `page` follows your page: its `color-scheme`, a `dark` class or
   * `data-theme="dark"`. `system` follows their device. Default: `page`.
   */
  mode?: "page" | "system" | "light" | "dark";
  colors?: {
    /** Main buttons, focus rings and drawn artwork. */
    accent?: AppearanceColor;
    /** Words on the accent colour. */
    accentText?: AppearanceColor;
    /** The card, menu or dialog. */
    background?: AppearanceColor;
    /** Behind the card, when the page has a layout. */
    page?: AppearanceColor;
    /** Inside inputs. */
    input?: AppearanceColor;
    text?: AppearanceColor;
    /** Quieter words. */
    muted?: AppearanceColor;
    border?: AppearanceColor;
    danger?: AppearanceColor;
  };
  /** The font, as CSS: `"var(--font-geist)"`. Default: your page's. */
  font?: string;
  /** The font for headings. Default: `font`. */
  headingFont?: string;
  /** The size of ordinary words, such as `16px`. A number is pixels. */
  fontSize?: string | number;
  /** How round the card is. Buttons and inputs follow it. A number is pixels. */
  radius?: string | number;
  /** How round buttons and inputs are, when they shouldn't follow `radius`. */
  controlRadius?: string | number;
  /** The space between parts. A number is pixels. Default: 20. */
  spacing?: string | number;
  /** How wide the form gets. A number is pixels. Default: 400. */
  width?: string | number;
  /** The box around a form: a line, a shadow, or none. Default: `outlined`. */
  card?: "outlined" | "raised" | "none";
  /** Your logo's address, or `false` for none. Default: the one in your dashboard. */
  logo?: string | false;
  /** Where the logo and the headings sit. Default: `start`. */
  align?: "start" | "center";
  /** The Google, GitHub and other buttons. */
  providers?: {
    /** `rows`: one under the other. `columns`: two side by side. `icons`: only their marks. Default: `rows`. */
    style?: "rows" | "columns" | "icons";
    /** Above or below the email field. Default: `top`. */
    position?: "top" | "bottom";
  };
  /** Sign-in and sign-up only: lay out the whole page around the form. */
  page?: AppearancePage | false;
  /** Classes of your own, by part: `{ button: "btn btn-primary" }`. */
  classes?: Partial<Record<AppearancePart, string>>;
  /** CSS of your own, by part: `{ title: { fontSize: 28 } }`. */
  styles?: Partial<Record<AppearancePart, Record<string, string | number>>>;
}

/** How every screen looks, with changes for one of them under its name. */
export interface Appearance extends ScreenAppearance {
  signIn?: ScreenAppearance;
  signUp?: ScreenAppearance;
  userButton?: ScreenAppearance;
  userProfile?: ScreenAppearance;
  organizationSwitcher?: ScreenAppearance;
  organizationProfile?: ScreenAppearance;
  createOrganization?: ScreenAppearance;
  actingBanner?: ScreenAppearance;
  /**
   * Put our CSS in this cascade layer. With Tailwind CSS 4 use `components`,
   * so its classes win over ours.
   */
  cssLayer?: string;
}

export type AppearanceScreen = Exclude<keyof Appearance, keyof ScreenAppearance | "cssLayer">;
