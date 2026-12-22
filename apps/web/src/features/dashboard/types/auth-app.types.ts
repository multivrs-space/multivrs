/** Each side of an app has its own users, keys and settings. */
export type AuthEnvironment = "production" | "development";

/** How many people a development environment holds. */
export const AUTH_DEVELOPMENT_USERS = 100;

/** A Multivrs Auth app in the dashboard's list, by its production side. */
export interface DashboardAuthApp {
  id: string;
  name: string;
  slug: string;
  /** Where its sign-in pages live, e.g. https://acme.auth.multivrs.space. */
  issuer: string;
  users: number;
  /** Null for apps made before environments, or once it's deleted. */
  development: { id: string; users: number } | null;
  createdAt: string;
  /** The project it is linked to; null when it belongs to the account. */
  project: { id: string; name: string; slug: string } | null;
}

export const AUTH_PROVIDERS = ["google", "github"] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

/** As the Auth service stores them, so one shape travels end to end. */
export interface AuthAppSettings {
  methods: Record<
    | "password"
    | "email_code"
    | "email_link"
    | "passkey"
    | "username"
    | AuthProvider,
    boolean
  >;
  require_email_verification: boolean;
  /** Sign-in links open only in the browser that asked for them. */
  email_link_same_browser: boolean;
  two_factor: "off" | "optional" | "required";
  allowed_redirect_urls: string[];
  restrictions: {
    /** Anyone; only invited or listed people; or those plus a waitlist. */
    mode: "public" | "restricted" | "waitlist";
    allowlist: string[];
    blocklist: string[];
    block_disposable_emails: boolean;
  };
  session: { inactivity_days: number; max_days: number };
  password: { min_length: number; check_leaked: boolean };
  branding: {
    display_name: string | null;
    logo_url: string | null;
    primary_color: string | null;
    /** Left out by an Auth service older than layouts. */
    layout?: AuthLayout;
    image_url?: string | null;
    headline?: string | null;
    tagline?: string | null;
    home_url?: string | null;
    hide_badge: boolean;
  };
  /** Set by billing: past the plan's emails, sign-in codes pause. */
  limits?: { sign_in_emails_paused: boolean };
}

/** How the hosted sign-in pages are laid out. */
export const AUTH_LAYOUTS = ["centered", "split", "cover"] as const;
export type AuthLayout = (typeof AUTH_LAYOUTS)[number];

export interface AuthProviderSetup {
  /** The app's own credentials, Multivrs's development ones, or neither. */
  source: "own" | "shared" | "none";
  clientId: string | null;
  callbackUrl: string;
}

/** One environment of an app. */
export interface AuthAppDetail
  extends Omit<DashboardAuthApp, "development" | "users"> {
  environment: AuthEnvironment;
  /** The other environment's id, if there is one. */
  siblingId: string | null;
  settings: AuthAppSettings;
  providers: Record<AuthProvider, AuthProviderSetup>;
  canEdit: boolean;
  /** Owners and admins only: deleting takes every user with it. */
  canDelete: boolean;
  /** Paid plans can take "Secured by Multivrs" off the sign-in pages. */
  canHideBadge: boolean;
}

export const AUTH_OVERVIEW_PERIODS = ["day", "week", "month"] as const;
export type AuthOverviewBy = (typeof AUTH_OVERVIEW_PERIODS)[number];

export interface AuthOverviewPeriod {
  /** Its first day, in UTC. Weeks start on Monday. */
  start: string;
  /** False for the one under way. */
  complete: boolean;
  sign_ups: number;
  /** Everyone who had ever signed up by its end. */
  sign_ups_total: number;
  sign_ins: number;
  failures: number;
  /** Active people: signed up in it, here last period too, or back again. */
  new: number;
  returning: number;
  back: number;
  /** Active last period but not in this one. Zero until it's complete. */
  left_count: number;
}

export interface AuthAppOverview {
  by: AuthOverviewBy;
  /** `new` and `active` cover the last 30 days. */
  users: { total: number; new: number; active: number };
  /** 30 days, 12 weeks or 12 months, oldest first. */
  periods: AuthOverviewPeriod[];
  /** Of `people` who could be back `after` periods later, how many were. */
  retention: { after: number; people: number; stayed: number }[];
}

export const AUTH_INVITATION_STATUSES = [
  "waiting",
  "invited",
  "joined",
] as const;
export type AuthInvitationStatus = (typeof AUTH_INVITATION_STATUSES)[number];

export interface AuthInvitation {
  id: string;
  email: string;
  status: AuthInvitationStatus;
  /** When they asked to join; null if they were invited without asking. */
  requested_at: string | null;
  invited_at: string | null;
  joined_at: string | null;
}

export interface AuthInvitationPage {
  data: AuthInvitation[];
  total: number;
  counts: Record<AuthInvitationStatus, number>;
}

export interface AuthInviteResult {
  invited: string[];
  skipped: { email: string; reason: string }[];
}

export type AuthUserSort = "joined" | "signed_in";

export interface AuthSecretKey {
  id: string;
  /** The last characters, to tell keys apart. */
  hint: string;
  createdAt: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  email_verified: boolean;
  username: string | null;
  name: string | null;
  image_url: string | null;
  banned: boolean;
  created_at: string;
  last_active_at: string | null;
  last_sign_in_at: string | null;
}

export interface AuthUserDetail {
  user: AuthUser & {
    public_metadata: Record<string, unknown>;
    /** Null for people who can't edit the app. */
    private_metadata: Record<string, unknown> | null;
    unsafe_metadata: Record<string, unknown>;
  };
  identities: {
    id: string;
    kind: "password" | AuthProvider;
    email: string | null;
    created_at: string;
    last_used_at: string | null;
  }[];
  passkeys: {
    id: string;
    /** The device it was added on, e.g. "Chrome on macOS". */
    name: string;
    created_at: string;
    last_used_at: string | null;
  }[];
  /** Null when they don't have it on. */
  two_factor: { on_since: string; codes_left: number } | null;
  sessions: {
    id: string;
    user_agent: string | null;
    ip: string | null;
    last_active_at: string;
  }[];
}

export type AuthLogKind = "all" | "users" | "failures" | "dashboard";

export interface AuthLogEntry {
  id: number;
  action: string;
  user_id: string | null;
  email: string | null;
  ip: string | null;
  user_agent: string | null;
  data: Record<string, unknown>;
  at: string;
}

export interface AuthLogPage {
  data: AuthLogEntry[];
  /** Pass as `before` for the next page; null on the last. */
  next: number | null;
}

/** What code needs for one environment, with the only sight of its key. */
export interface AuthEnvironmentKeys {
  id: string;
  issuer: string;
  secretKey: string;
}

export interface CreatedAuthApp {
  name: string;
  projectName: string | null;
  production: AuthEnvironmentKeys;
  development: AuthEnvironmentKeys;
  /** Production's variables were saved to the linked project. */
  savedToProject: boolean;
}
