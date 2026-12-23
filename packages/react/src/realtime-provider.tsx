"use client";

import {
  type Channel,
  type Connection,
  connect,
  type Member,
  type Message,
  type Pass,
  type Status,
} from "@multivrs/realtime/client";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

interface Realtime {
  connection: Connection | null;
  status: Status;
}

const Context = createContext<Realtime | null>(null);

/**
 * One connection for everything below it. `pass` is a route on your server
 * that answers with a pass for the signed-in person (createPass from
 * @multivrs/realtime), or a function that gets one.
 */
export function RealtimeProvider({
  children,
  pass,
}: {
  children?: ReactNode;
  pass: string | (() => Promise<Pass>);
}) {
  const [status, setStatus] = useState<Status>("connecting");
  const [connection, setConnection] = useState<Connection | null>(null);
  // The latest pass, without reconnecting when a new function is passed in.
  const latest = useRef(pass);
  latest.current = pass;
  useEffect(() => {
    const opened = connect({
      pass:
        typeof latest.current === "string"
          ? latest.current
          : () => (latest.current as () => Promise<Pass>)(),
      onStatus: setStatus,
    });
    setConnection(opened);
    return () => opened.close();
  }, []);
  return <Context.Provider value={{ connection, status }}>{children}</Context.Provider>;
}

export interface UseChannel<Presence> {
  /** Whether the connection is up. */
  status: Status;
  /** Everyone in the channel now, you included. */
  members: Member<Presence>[];
  /** Send to everyone else in the channel. */
  send(event: string, data?: unknown): Promise<void>;
  /** Share something about yourself here, such as a name or a cursor. */
  setPresence(presence: Presence): Promise<void>;
  /** Why joining failed, if it did. */
  error: Error | null;
}

const notJoined = () => Promise.reject(new Error("Multivrs: the channel isn't joined yet."));

/**
 * Join a channel while the component is on screen. `onMessage` hears every
 * event, or only `event` when you give one.
 */
export function useChannel<Data = unknown, Presence = unknown>(
  name: string,
  options: {
    event?: string;
    onMessage?: (message: Message<Data>) => void;
    /** What others see about you here. Shared again whenever it changes. */
    presence?: Presence;
  } = {},
): UseChannel<Presence> {
  const realtime = useContext(Context);
  if (!realtime)
    throw new Error(
      'Multivrs: wrap realtime components in <RealtimeProvider>, in a file that starts with "use client".',
    );
  const [channel, setChannel] = useState<Channel | null>(null);
  const [members, setMembers] = useState<Member<Presence>[]>([]);
  const [error, setError] = useState<Error | null>(null);
  const onMessage = useRef(options.onMessage);
  onMessage.current = options.onMessage;
  const event = options.event ?? "*";

  useEffect(() => {
    if (!realtime.connection) return;
    const joined = realtime.connection.channel(name);
    setChannel(joined);
    setError(null);
    const stops = [
      joined.on<Data>(event, (message) => onMessage.current?.(message)),
      joined.onMembers<Presence>(setMembers),
      joined.onError(setError),
    ];
    return () => {
      for (const stop of stops) stop();
      joined.leave();
      setChannel(null);
      setMembers([]);
    };
  }, [realtime.connection, name, event]);

  const shared = JSON.stringify(options.presence);
  useEffect(() => {
    // Not connected now: it's sent when the connection is back.
    if (shared !== undefined) channel?.setPresence(JSON.parse(shared)).catch(() => {});
  }, [channel, shared]);

  const send = useCallback(
    (sent: string, data?: unknown) => (channel ? channel.send(sent, data) : notJoined()),
    [channel],
  );
  const setPresence = useCallback(
    (presence: Presence) => (channel ? channel.setPresence(presence) : notJoined()),
    [channel],
  );
  return { error, members, send, setPresence, status: realtime.status };
}
