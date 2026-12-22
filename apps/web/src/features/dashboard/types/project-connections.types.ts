/** What was connected by itself when something joined a project. */
export interface ProjectConnections {
  /** The project's name, or null when nothing could be connected. */
  project: string | null;
  connected: string[];
  /** What was left alone, and why. */
  skipped: string[];
}
