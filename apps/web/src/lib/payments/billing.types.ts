export const PLAN_KEYS = ["hobby", "pro", "enterprise"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
/** A plan as shown: `unlimited` is the limit-exempt Multivrs team account. */
export type DisplayPlan = PlanKey | "unlimited";

export const ADD_ON_KEYS = [
  "developer_seat",
  "speed_insights",
  "web_analytics_plus",
  "observability_plus",
  "mail_volume",
  "database",
] as const;
export type AddOnKey = (typeof ADD_ON_KEYS)[number];

/** The add-ons sold as Pro modules at checkout. */
export const MODULE_ADD_ON_KEYS = [
  "developer_seat",
  "mail_volume",
  "observability_plus",
  "database",
] as const satisfies readonly AddOnKey[];
export type ModuleAddOnKey = (typeof MODULE_ADD_ON_KEYS)[number];

const RESOURCE_KEYS = [
  "projects",
  "developer_seats",
  "mailboxes",
  "mail_aliases",
  "mail_domains",
  "mailbox_members",
  "firewall_rules",
  "ip_blocks",
  "bypass_rules",
  "environment_variables",
  "log_drains",
  "concurrent_sandboxes",
  "bulk_redirects",
  "edge_config_entries",
  "microfrontend_routes",
  "workflows",
  "cron_jobs",
  "databases",
  "database_storage_mb",
  "realtime_connections",
  "auth_active_users",
  "auth_emails",
] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];

export type AddOnState = Partial<Record<AddOnKey, number>>;

export type MetricDefinition = {
  eventName: string;
  hobbyAllowance: bigint;
  proAllowance: bigint;
  unitPriceCents: number;
  unitSize: bigint;
  projectScoped?: boolean;
};

export type EntitlementContext = {
  addOns: AddOnState;
  entitlementOverrides: Record<string, number | null>;
  isLimitExempt: boolean;
  overageRateOverrides: Record<string, number>;
  overagesEnabled: boolean;
  plan: PlanKey;
  spendLimitCents: number | null;
};

export type UsageDecision = {
  allowed: boolean;
  estimatedCostDeltaCents: number;
  overageDelta: bigint;
  reason: string | null;
};
