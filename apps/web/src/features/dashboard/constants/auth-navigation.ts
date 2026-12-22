import {
  LiveEarth,
  LiveFingerprint,
  LiveHistory,
  LiveKeyRound,
  LiveLayoutGrid,
  LiveMail,
  LiveMailPlus,
  LiveNetwork,
  LiveScrollText,
  LiveSettings,
  LiveShieldCheck,
  LiveSparkles,
  LiveUsersRound,
  LiveWebhook,
} from "@/components/icons/animated";

export const AUTH_VIEWS = [
  "overview",
  "users",
  "organizations",
  "invitations",
  "methods",
  "access",
  "branding",
  "emails",
  "languages",
  "connect",
  "sessions",
  "webhooks",
  "logs",
  "settings",
] as const;
export type AuthView = (typeof AUTH_VIEWS)[number];

/** Pages anyone who can open the app may read; the rest change it. */
export const AUTH_READ_ONLY_VIEWS: readonly AuthView[] = [
  "overview",
  "users",
  "organizations",
  "invitations",
  "logs",
];

/** One Auth app's pages in the sidebar, grouped by what you do there. */
export const AUTH_NAVIGATION = [
  { label: "Overview", view: "overview", icon: LiveLayoutGrid },
  { label: "Users", view: "users", icon: LiveUsersRound },
  { label: "Organizations", view: "organizations", icon: LiveNetwork },
  { label: "Invitations", view: "invitations", icon: LiveMailPlus },
  { divider: "Sign-in" },
  { label: "Methods", view: "methods", icon: LiveFingerprint },
  { label: "Who can join", view: "access", icon: LiveShieldCheck },
  { label: "Branding", view: "branding", icon: LiveSparkles },
  { label: "Emails", view: "emails", icon: LiveMail },
  { label: "Languages", view: "languages", icon: LiveEarth },
  { divider: "Connect" },
  { label: "Keys and URLs", view: "connect", icon: LiveKeyRound },
  { label: "Sessions", view: "sessions", icon: LiveHistory },
  { label: "Webhooks", view: "webhooks", icon: LiveWebhook },
  { divider: "Manage" },
  { label: "Logs", view: "logs", icon: LiveScrollText },
  { label: "Settings", view: "settings", icon: LiveSettings },
] as const;
