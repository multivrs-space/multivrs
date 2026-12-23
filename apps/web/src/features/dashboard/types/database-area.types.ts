import type { DashboardDatabase } from "./database.types";

/** What one project has under Multivrs Database. */
export interface DatabaseAreaProject {
  id: string;
  name: string;
  slug: string;
  faviconUrl: string | null;
  databases: DashboardDatabase[];
  files: { count: number; bytes: number };
  /** Its messages ran out for this month. */
  realtimePaused: boolean;
}

export interface DatabaseArea {
  projects: DatabaseAreaProject[];
  /** Databases that belong to the account and aren't in a project. */
  loose: DashboardDatabase[];
}
