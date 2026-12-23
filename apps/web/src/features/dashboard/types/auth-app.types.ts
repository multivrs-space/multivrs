/** Each side of an app has its own users, keys and settings. */
export type AuthEnvironment = "production" | "development";

/** How many people a development environment holds. */
export const AUTH_DEVELOPMENT_USERS = 100;

/** A Multivrs Auth app in the dashboard's list, by its production side. */
export interface DashboardAuthApp {
  id: string;
  name: string;
  slug: string;
  /** Its address, e.g. https://acme.auth.multivrs.app. */
  issuer: string;
  users: number;
  /** Null for apps made before environments, or once it's deleted. */
  development: { id: string; users: number } | null;
  createdAt: string;
  /** The project it is linked to; null when it belongs to the account. */
  project: { id: string; name: string; slug: string } | null;
}

/** A provider of the developer's own, as the Auth service stores it. */
export interface AuthCustomProvider {
  /** Starts with `custom_`. */
  id: string;
  name: string;
  icon_url: string | null;
  /** Where the addresses were read from, for OpenID Connect. */
  issuer: string | null;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  scopes: string;
  basic_auth: boolean;
  /** Every address it gives counts as proved. */
  trust_email: boolean;
}

/** As the Auth service stores them, so one shape travels end to end. */
export interface AuthAppSettings {
  methods: Record<
    | "password"
    | "email_code"
    | "email_link"
    | "passkey"
    | "username"
    | "google"
    | "github",
    boolean
  > & {
    /** The other providers that are on, by id. */
    social?: string[];
    /** Google's own prompt, on the app's pages. */
    google_one_tap?: boolean;
    /** People can start without an account. */
    guest?: boolean;
  };
  custom_providers?: AuthCustomProvider[];
  require_email_verification: boolean;
  /** Sign-in links open only in the browser that asked for them. */
  email_link_same_browser: boolean;
  two_factor: "off" | "optional" | "required";
  allowed_redirect_urls: string[];
  /** The app's own pages, where links in emails lead. */
  pages?: { sign_in_url: string | null; sign_up_url: string | null };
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
    custom_css?: string | null;
  };
  legal?: {
    terms_url: string | null;
    privacy_url: string | null;
    required: boolean;
  };
  bot_protection?: boolean;
  /** Added to every access token. */
  claims?: Record<string, unknown>;
  token_templates?: AuthTokenTemplate[];
  /** The app's own words, by language and then by the English. */
  wording?: AuthWording;
  emails?: {
    from_name: string | null;
    reply_to: string | null;
    templates: Partial<Record<AuthEmailKind, AuthEmailTemplate>>;
  };
  /** Left out by an Auth service older than organizations. */
  organizations?: AuthOrganizationSettings;
  /** Set by billing: past the plan's emails, sign-in codes pause. */
  limits?: { sign_in_emails_paused: boolean };
}

/** A role people can have in an organization. */
export interface AuthRole {
  key: string;
  name: string;
  permissions: string[];
}

export interface AuthOrganizationSettings {
  enabled: boolean;
  /** People can make their own, not only the app's servers. */
  people_can_create: boolean;
  /** People with an address at an organization's own domain can join it. */
  email_domains: boolean;
  /** Organizations can put their people in teams. */
  teams: boolean;
  /** The app's own, such as `invoices:write`. */
  permissions: string[];
  /** Besides admin and member. One called `member` changes what members can do. */
  roles: AuthRole[];
}

export interface AuthOrganization {
  id: string;
  slug: string;
  name: string;
  image_url: string | null;
  members: number;
  created_at: string;
}

export interface AuthOrganizationMember {
  user_id: string;
  email: string | null;
  name: string | null;
  image_url: string | null;
  role: string;
  /** The short names of the teams they're in. */
  teams: string[];
  joined_at: string;
}

export interface AuthOrganizationDomain {
  id: string;
  domain: string;
  /** Join by themselves when they sign in, or be offered to. */
  mode: "join" | "suggest";
  role: string;
  verified_at: string | null;
  /** The DNS record to add, until it's verified. */
  record: { type: string; name: string; value: string } | null;
}

export interface AuthTeam {
  id: string;
  slug: string;
  name: string;
  members: number;
}

export type AuthHookKind = "sign_up" | "sign_in";

/** An address of the app's own that is asked before someone gets in. */
export interface AuthHook {
  kind: AuthHookKind;
  url: string;
  enabled: boolean;
  /** Let people in when it doesn't answer. */
  let_in: boolean;
  last_error: string | null;
  last_error_at: string | null;
}

export type AuthHookTest =
  | { ok: true; allow: boolean; message: string | null }
  | { ok: false; error: string };

export interface AuthLogStream {
  url: string;
  enabled: boolean;
  has_authorization: boolean;
  last_sent_at: string | null;
  last_error: string | null;
  /** Entries still to send, counted up to 10,000. */
  waiting: number;
}

export interface AuthImportResult {
  created: { index: number; id: string }[];
  skipped: { index: number; reason: string }[];
}

export interface AuthOrganizationInvitation {
  id: string;
  email: string;
  role: string;
  sent_at: string;
  expires_at: string;
}

export type AuthWording = Record<string, Record<string, string>>;

/** A token for another service, such as a database that checks it. */
export interface AuthTokenTemplate {
  name: string;
  audience: string;
  seconds: number;
  claims: Record<string, unknown>;
}

export const AUTH_EMAIL_KINDS = [
  "sign_in",
  "verify_email",
  "reset_password",
  "change_email",
  "invitation",
] as const;
export type AuthEmailKind = (typeof AUTH_EMAIL_KINDS)[number];

export interface AuthEmailTemplate {
  subject: string;
  body: string;
}

/** The app's own mail server. Its password never leaves the Auth service. */
export interface AuthEmailSender {
  host: string;
  port: number;
  username: string;
  from_address: string;
  /** The last time it refused an email, and why. */
  failed_at: string | null;
  failure: string | null;
}

/** The app's own address for its sign-in pages, and what it still needs. */
export interface AuthDomain {
  domain: string | null;
  active: boolean;
  records: {
    type: string;
    /** What goes in the DNS host's name field. */
    host: string;
    value: string;
    done: boolean;
  }[];
  /** Where those records go, when we can tell, such as Cloudflare. */
  dnsHost: string | null;
  /** Why it isn't working yet, beyond a missing record. */
  problem: string | null;
}

/** How the hosted sign-in pages are laid out. */
export const AUTH_LAYOUTS = ["centered", "split", "cover"] as const;
export type AuthLayout = (typeof AUTH_LAYOUTS)[number];

export interface AuthProviderSetup {
  /** `google`, or `custom_…` for one of the developer's own. */
  id: string;
  label: string;
  icon: { box: string; path: string; color: string | null } | null;
  iconUrl: string | null;
  /** What it asks for besides an ID and a secret, such as Apple's team ID. */
  needs: string[];
  options: Record<string, string>;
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
  /** Every provider it could offer, in the order people see them. */
  providers: AuthProviderSetup[];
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
  /** The app's own id for them. */
  external_id?: string | null;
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
    /** `password`, or a provider. */
    kind: string;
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

export interface AuthWebhook {
  id: string;
  url: string;
  /** Empty for every event. */
  events: string[];
  enabled: boolean;
  created_at: string;
  /** Events from the last day that haven't arrived. */
  failing: number;
}

export interface AuthWebhookDelivery {
  id: string;
  event: string;
  data: Record<string, unknown>;
  created_at: string;
  attempts: number;
  /** When it's tried next; null once it arrived or we gave up. */
  next_attempt_at: string | null;
  delivered_at: string | null;
  last_status: number | null;
  last_error: string | null;
}
