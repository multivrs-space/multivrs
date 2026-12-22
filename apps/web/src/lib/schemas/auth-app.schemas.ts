import { z } from "zod";
import {
  AUTH_INVITATION_STATUSES,
  AUTH_OVERVIEW_PERIODS,
  AUTH_PROVIDERS,
} from "@/features/dashboard/types/auth-app.types";

/**
 * Shapes the dashboard accepts for Auth apps. The Auth service checks the
 * values themselves (URLs, colours, limits) and words its own errors.
 */
const nameSchema = z.string().trim().min(1, "Give the app a name").max(100);

export const authAppIdSchema = z.string().regex(/^app_[A-Za-z0-9]{1,60}$/);
export const authUserIdSchema = z.string().regex(/^user_[A-Za-z0-9]{1,60}$/);
export const authKeyIdSchema = z.string().regex(/^key_[A-Za-z0-9]{1,60}$/);
export const authInvitationIdSchema = z
  .string()
  .regex(/^inv_[A-Za-z0-9]{1,60}$/);
export const authProviderSchema = z.enum(AUTH_PROVIDERS);

export const createAuthAppSchema = z.object({
  /** The account (its URL slug) the app belongs to. */
  account: z.string().min(1).max(64),
  name: nameSchema,
  slug: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/,
      "Use 3 to 40 lowercase letters, numbers and dashes",
    ),
  projectId: z.uuid().nullable().optional(),
  /** Save Production's issuer, client ID and secret key to the project. */
  saveVariables: z.boolean().default(false),
});

export const updateAuthAppSchema = z
  .object({ name: nameSchema, projectId: z.uuid().nullable() })
  .partial();

const list = z.array(z.string().max(320)).max(1000);
const count = z.number().int().min(0).max(10_000);
const text = z.string().max(2000).nullable();

/** Any part of the settings; what's left out stays as it is. */
export const authAppSettingsPatchSchema = z.strictObject({
  methods: z
    .strictObject({
      password: z.boolean(),
      email_code: z.boolean(),
      email_link: z.boolean(),
      passkey: z.boolean(),
      username: z.boolean(),
      google: z.boolean(),
      github: z.boolean(),
    })
    .partial()
    .optional(),
  require_email_verification: z.boolean().optional(),
  email_link_same_browser: z.boolean().optional(),
  two_factor: z.enum(["off", "optional", "required"]).optional(),
  allowed_redirect_urls: z.array(z.string().max(2000)).max(100).optional(),
  restrictions: z
    .strictObject({
      mode: z.enum(["public", "restricted", "waitlist"]),
      allowlist: list,
      blocklist: list,
      block_disposable_emails: z.boolean(),
    })
    .partial()
    .optional(),
  session: z
    .strictObject({ inactivity_days: count, max_days: count })
    .partial()
    .optional(),
  password: z
    .strictObject({ min_length: count, check_leaked: z.boolean() })
    .partial()
    .optional(),
  branding: z
    .strictObject({
      display_name: text,
      logo_url: text,
      primary_color: text,
      layout: z.enum(["centered", "split", "cover"]),
      image_url: text,
      headline: text,
      tagline: text,
      home_url: text,
      // Pro and up; the service checks the plan.
      hide_badge: z.boolean(),
    })
    .partial()
    .optional(),
});
export type AuthAppSettingsPatch = z.infer<typeof authAppSettingsPatchSchema>;

export const authProviderCredentialsSchema = z.object({
  clientId: z.string().trim().min(1, "Enter the client ID").max(500),
  clientSecret: z.string().trim().min(1, "Enter the client secret").max(2000),
});

export const createAuthKeySchema = z.object({
  /** Replace the linked project's secret key variable with the new key. */
  saveToProject: z.boolean().default(false),
});

const search = {
  query: z.string().max(200).catch(""),
  offset: z.coerce.number().int().min(0).max(10_000_000).catch(0),
};

export const authUserSearchSchema = z.object({
  ...search,
  sort: z.enum(["joined", "signed_in"]).catch("joined"),
  order: z.enum(["asc", "desc"]).catch("desc"),
});

export const authOverviewQuerySchema = z.object({
  by: z.enum(AUTH_OVERVIEW_PERIODS).catch("day"),
});

export const authInvitationSearchSchema = z.object({
  ...search,
  status: z.enum(AUTH_INVITATION_STATUSES).catch("waiting"),
});

export const inviteAuthUsersSchema = z.object({
  emails: z
    .array(z.string().trim().min(1).max(320))
    .min(1, "Enter at least one email address")
    .max(50, "Invite up to 50 people at a time"),
});

export const authLogQuerySchema = z.object({
  kind: z.enum(["all", "users", "failures", "dashboard"]).catch("all"),
  before: z.coerce.number().int().positive().optional().catch(undefined),
});

export const authUserBannedSchema = z.object({ banned: z.boolean() });
