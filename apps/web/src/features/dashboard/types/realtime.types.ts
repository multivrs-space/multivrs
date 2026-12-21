/** A pass to a project's channels, and where to use it. */
export interface RealtimeAccess {
  url: string;
  token: string;
  expiresAt: string;
}

export interface RealtimeUsage {
  /** Sent and delivered this billing period, up to the last hourly count. */
  messages: number;
  /** Null for no limit. */
  includedMessages: number | null;
  /** More messages are billed instead of refused. */
  paysForExtra: boolean;
  /** How many may be connected at once; null for no limit. */
  connections: number | null;
}
