import {
  LiveFingerprint,
  LiveHistory,
  LiveKeyRound,
  LiveLayoutGrid,
  LiveMailPlus,
  LiveScrollText,
  LiveSettings,
  LiveShieldCheck,
  LiveSparkles,
  LiveUsersRound,
} from "@/components/icons/animated";

export const AUTH_VIEWS = [
  "overview",
  "users",
  "invitations",
  "methods",
  "access",
  "branding",
  "connect",
  "sessions",
  "logs",
  "settings",
] as const;
export type AuthView = (typeof AUTH_VIEWS)[number];

/** Pages anyone who can open the app may read; the rest change it. */
export const AUTH_READ_ONLY_VIEWS: readonly AuthView[] = [
  "overview",
  "users",
  "invitations",
  "logs",
];

/** One Auth app's pages in the sidebar, grouped by what you do there. */
export const AUTH_NAVIGATION = [
  { label: "Overview", view: "overview", icon: LiveLayoutGrid },
  { label: "Users", view: "users", icon: LiveUsersRound },
  { label: "Invitations", view: "invitations", icon: LiveMailPlus },
  { divider: "Sign-in" },
  { label: "Methods", view: "methods", icon: LiveFingerprint },
  { label: "Who can join", view: "access", icon: LiveShieldCheck },
  { label: "Branding", view: "branding", icon: LiveSparkles },
  { divider: "Connect" },
  { label: "Keys and URLs", view: "connect", icon: LiveKeyRound },
  { label: "Sessions", view: "sessions", icon: LiveHistory },
  { divider: "Manage" },
  { label: "Logs", view: "logs", icon: LiveScrollText },
  { label: "Settings", view: "settings", icon: LiveSettings },
] as const;
