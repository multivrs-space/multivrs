import { z } from "zod";
import {
  AUTH_EMAIL_KINDS,
  AUTH_INVITATION_STATUSES,
  AUTH_OVERVIEW_PERIODS,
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
export const authOrganizationIdSchema = z
  .string()
  .regex(/^org_[A-Za-z0-9]{1,60}$/);
export const authOrganizationInvitationIdSchema = z
  .string()
  .regex(/^oinv_[A-Za-z0-9]{1,60}$/);
export const authOrganizationDomainIdSchema = z
  .string()
  .regex(/^odom_[A-Za-z0-9]{1,60}$/);
export const authTeamIdSchema = z.string().regex(/^team_[A-Za-z0-9]{1,60}$/);
export const authHookKindSchema = z.enum(["sign_up", "sign_in"]);
export const authWebhookIdSchema = z.string().regex(/^wh_[A-Za-z0-9]{1,60}$/);
export const authDeliveryIdSchema = z.string().regex(/^evt_[A-Za-z0-9]{1,60}$/);
export const authProviderSchema = z.string().regex(/^[a-z0-9_-]{1,60}$/);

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
  .object({
    /** They said yes to linking it to the rest of the project. */
    connect: z.boolean(),
    name: nameSchema,
    projectId: z.uuid().nullable(),
  })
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
      google_one_tap: z.boolean(),
      guest: z.boolean(),
      social: z.array(authProviderSchema).max(60),
    })
    .partial()
    .optional(),
  require_email_verification: z.boolean().optional(),
  email_link_same_browser: z.boolean().optional(),
  two_factor: z.enum(["off", "optional", "required"]).optional(),
  allowed_redirect_urls: z.array(z.string().max(2000)).max(100).optional(),
  pages: z
    .strictObject({
      sign_in_url: z.string().max(2000).nullable(),
      sign_up_url: z.string().max(2000).nullable(),
    })
    .partial()
    .optional(),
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
      custom_css: z.string().max(20_000).nullable(),
    })
    .partial()
    .optional(),
  legal: z
    .strictObject({
      terms_url: text,
      privacy_url: text,
      required: z.boolean(),
    })
    .partial()
    .optional(),
  bot_protection: z.boolean().optional(),
  organizations: z
    .strictObject({
      enabled: z.boolean(),
      people_can_create: z.boolean(),
      email_domains: z.boolean(),
      teams: z.boolean(),
      permissions: z.array(z.string().max(60)).max(100),
      roles: z
        .array(
          z.strictObject({
            key: z.string().max(60),
            name: z.string().max(60),
            permissions: z.array(z.string().max(60)).max(100),
          }),
        )
        .max(30),
    })
    .partial()
    .optional(),
  claims: z.record(z.string().max(100), z.unknown()).optional(),
  token_templates: z
    .array(
      z.strictObject({
        name: z.string().max(60),
        audience: z.string().max(300),
        seconds: z.number().int(),
        claims: z.record(z.string().max(100), z.unknown()),
      }),
    )
    .max(20)
    .optional(),
  wording: z
    .record(
      z.string().max(3),
      z.record(z.string().max(500), z.string().max(1000)),
    )
    .optional(),
  emails: z
    .strictObject({
      from_name: z.string().max(80).nullable(),
      reply_to: z.string().max(320).nullable(),
      templates: z.partialRecord(
        z.enum(AUTH_EMAIL_KINDS),
        z.strictObject({
          subject: z.string().max(200),
          body: z.string().max(5000),
        }),
      ),
    })
    .optional(),
});
export type AuthAppSettingsPatch = z.infer<typeof authAppSettingsPatchSchema>;

export const authProviderCredentialsSchema = z.object({
  clientId: z.string().trim().min(1, "Enter the client ID").max(500),
  /** Left out, the saved one stays. */
  clientSecret: z.string().trim().max(4000).optional(),
  options: z.record(z.string().max(40), z.string().max(200)).default({}),
  /** What one of the developer's own providers is. */
  custom: z
    .strictObject({
      name: z.string().trim().min(1, "Give the provider a name").max(40),
      icon_url: z.string().max(2000).nullable(),
      issuer: z.string().max(2000).nullable(),
      authorize_url: z.string().max(2000),
      token_url: z.string().max(2000),
      userinfo_url: z.string().max(2000),
      scopes: z.string().max(500),
      basic_auth: z.boolean(),
      trust_email: z.boolean(),
    })
    .optional(),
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

export const authOrganizationSearchSchema = z.object(search);

const organizationName = z.string().trim().min(1, "Give it a name").max(64);
const roleKey = z.string().min(1).max(60);

export const createAuthOrganizationSchema = z.object({
  name: organizationName,
});

export const updateAuthOrganizationSchema = z
  .object({
    name: organizationName,
    slug: z.string().trim().min(1, "Give it a short name").max(48),
    image_url: z.string().trim().max(2000),
  })
  .partial();

export const inviteToAuthOrganizationSchema = inviteAuthUsersSchema.extend({
  role: roleKey,
});

export const authOrganizationRoleSchema = z.object({ role: roleKey });

const domainMode = z.enum(["join", "suggest"]);

export const addAuthOrganizationDomainSchema = z.object({
  domain: z.string().trim().min(1, "Enter a domain").max(253),
  mode: domainMode,
  role: roleKey,
});

export const updateAuthOrganizationDomainSchema = z
  .object({ mode: domainMode, role: roleKey })
  .partial();

export const authTeamSchema = z.object({ name: organizationName });

export const actAsAuthUserSchema = z.object({
  minutes: z.number().int().min(1).max(480),
});

/** The Auth service checks each person and says what's wrong with one. */
export const importAuthUsersSchema = z.object({
  users: z
    .array(z.record(z.string().max(60), z.unknown()))
    .min(1)
    .max(100),
});

const outsideUrl = z.string().trim().min(1, "Enter an address").max(2000);

export const saveAuthHookSchema = z.object({
  url: outsideUrl,
  enabled: z.boolean(),
  let_in: z.boolean(),
});

export const saveAuthLogStreamSchema = z.object({
  url: outsideUrl,
  enabled: z.boolean(),
  /** Left out, the saved one stays; empty, it's taken away. */
  authorization: z.string().max(2000).optional(),
  from_start: z.boolean().optional(),
});

export const authLogQuerySchema = z.object({
  kind: z.enum(["all", "users", "failures", "dashboard"]).catch("all"),
  before: z.coerce.number().int().positive().optional().catch(undefined),
});

export const authUserBannedSchema = z.object({ banned: z.boolean() });

const webhookEvents = z.array(z.string().max(60)).max(50);

export const createAuthWebhookSchema = z.object({
  url: z.string().trim().min(1, "Enter an address").max(2000),
  /** Empty for every event. */
  events: webhookEvents.default([]),
});

export const updateAuthWebhookSchema = z
  .object({
    url: z.string().trim().min(1, "Enter an address").max(2000),
    events: webhookEvents,
    enabled: z.boolean(),
  })
  .partial();

export const authEmailSenderSchema = z.object({
  host: z.string().trim().min(1, "Enter your mail server's address").max(253),
  port: z.number().int().min(1).max(65_535),
  username: z.string().trim().min(1, "Enter the username").max(300),
  /** Left out, the saved one stays. */
  password: z.string().max(1000).optional(),
  from_address: z.string().trim().min(1, "Enter an address").max(320),
});

export const testAuthEmailSenderSchema = z.object({
  to: z.string().trim().min(1, "Enter an address").max(320),
});

export const authDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]*$/,
      "Use a subdomain of yours, such as login.example.com",
    ),
});
