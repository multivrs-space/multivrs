import {
  LiveArchive,
  LiveBoxes,
  LiveChartColumn,
  LiveLayoutGrid,
  LiveNetwork,
  LiveScrollText,
  LiveSettings,
  LiveSquareFunction,
  LiveSquareTerminal,
  LiveTable,
} from "@/components/icons/animated";

export const DATABASE_VIEWS = [
  "overview",
  "tables",
  "documents",
  "functions",
  "sql",
  "api",
  "metrics",
  "logs",
  "backups",
  "settings",
] as const;
export type DatabaseView = (typeof DATABASE_VIEWS)[number];

/** One database's pages in the sidebar, grouped by what you do there. */
export const DATABASE_NAVIGATION = [
  { label: "Overview", view: "overview", icon: LiveLayoutGrid },
  { divider: "Data" },
  { label: "Tables", view: "tables", icon: LiveTable },
  { label: "Documents", view: "documents", icon: LiveBoxes },
  { label: "Functions", view: "functions", icon: LiveSquareFunction },
  { label: "SQL", view: "sql", icon: LiveSquareTerminal },
  { label: "API", view: "api", icon: LiveNetwork },
  { divider: "Observe" },
  { label: "Metrics", view: "metrics", icon: LiveChartColumn },
  { label: "Logs", view: "logs", icon: LiveScrollText },
  { divider: "Manage" },
  { label: "Backups", view: "backups", icon: LiveArchive },
  { label: "Settings", view: "settings", icon: LiveSettings },
] as const;
