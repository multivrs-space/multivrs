import { z } from "zod";

/** The longest message either way, in characters. */
export const MAX_MESSAGE = 100_000;
/** What someone may say about themselves in a channel, in characters. */
const MAX_PRESENCE = 1_000;

const channel = z.string().regex(/^[\w:./-]{1,100}$/, "Not a channel name");
const event = z.string().min(1).max(100);
/** The sender's own number for this message, sent back with the answer. */
const ref = z.number().int().optional();
const presence = z
  .unknown()
  .refine(
    (value) => JSON.stringify(value ?? null).length <= MAX_PRESENCE,
    `Presence can be ${MAX_PRESENCE} characters`,
  );

/** What a connected browser or app may say. */
export const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("join"), channel, presence: presence.optional(), ref }),
  z.object({ type: z.literal("leave"), channel, ref }),
  z.object({ type: z.literal("presence"), channel, presence, ref }),
  z.object({ type: z.literal("send"), channel, event, data: z.unknown().optional(), ref }),
]);

/** What a project's server sends in one request. */
export const publishSchema = z.object({
  messages: z
    .array(z.object({ channel, event, data: z.unknown().optional() }))
    .min(1)
    .max(100),
});

export interface Member {
  /** One connection. The same person can have several. */
  id: string;
  user: string | null;
  presence: unknown;
}

/** What we say to a connected browser or app. */
export type ServerMessage =
  | { type: "ready"; id: string }
  | { type: "joined"; channel: string; members: Member[]; ref?: number }
  | { type: "done"; ref?: number }
  | { type: "error"; message: string; ref?: number }
  | { type: "member"; channel: string; member: Member }
  | { type: "left"; channel: string; id: string }
  | {
      type: "message";
      channel: string;
      event: string;
      data: unknown;
      /** Null when the project's own server sent it. */
      from: { id: string; user: string | null } | null;
    };
