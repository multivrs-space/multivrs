export type FunctionKind = "query" | "mutation" | "action" | "http";

export interface DeployedFunction {
  name: string;
  kind: FunctionKind;
  /** Pages can call it; otherwise only other functions can. */
  public: boolean;
  /** What it takes, as JSON Schema, or null when it doesn't say. */
  args: Record<string, unknown> | null;
}

export interface FunctionCron {
  name: string;
  every: { seconds: number } | { cron: string };
  function: string;
  args: unknown;
  next_at: string;
  last_at: string | null;
}

/** What's running now. */
export interface FunctionDeployment {
  id: number;
  by: string | null;
  at: string;
  functions: DeployedFunction[];
  routes: { method: string; path: string }[];
  crons: FunctionCron[];
}

export interface DatabaseFunctions {
  /** Whether the database has keys, which functions need. */
  apiOn: boolean;
  canEdit: boolean;
  /** Where people's own addresses, made with http(), answer. */
  httpUrl: string | null;
  url: string | null;
  deployed: FunctionDeployment | null;
}

export interface PastDeployment {
  id: number;
  by: string | null;
  at: string;
  functions: number;
  active: boolean;
}

export interface FunctionVariable {
  name: string;
  /** Null for people who may only look. */
  value: string | null;
  updated_at: string;
}

export interface FunctionLog {
  id: number;
  at: string;
  function: string;
  kind: FunctionKind;
  /** What started it. */
  source: string;
  ms: number;
  error: string | null;
  lines: { level: string; text: string }[];
}

export interface FunctionJob {
  id: string;
  function: string;
  args: unknown;
  state: "waiting" | "running" | "done" | "failed" | "cancelled";
  run_at: string;
  cron: string | null;
  tries: number;
  finished_at: string | null;
  error: string | null;
}
