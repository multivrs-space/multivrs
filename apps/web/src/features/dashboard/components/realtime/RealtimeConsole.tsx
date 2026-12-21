"use client";

import {
  type Channel,
  type Connection,
  connect,
  type Member,
  type Status,
} from "@multivrs/realtime/client";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveSend, LiveZap } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { RealtimeAccess } from "@/features/dashboard/types/realtime.types";
import { readableError } from "@/lib/api/request.client";

interface Line {
  id: number;
  event: string;
  text: string;
  from: string;
  mine: boolean;
}

const MOST_LINES = 100;

const STATUS = {
  connecting: { label: "Connecting", tone: "building" },
  connected: { label: "Connected", tone: "ready" },
  closed: { label: "Not connected", tone: "queued" },
} as const;

/** Join one of the project's channels from here: hear it, and send to it. */
export function RealtimeConsole({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<Status>("closed");
  const [name, setName] = useState("room:1");
  const [joined, setJoined] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const connection = useRef<Connection | null>(null);
  const channel = useRef<Channel | null>(null);
  const count = useRef(0);

  useEffect(() => () => connection.current?.close(), []);

  function add(line: Omit<Line, "id">) {
    count.current += 1;
    const id = count.current;
    setLines((all) => [...all, { ...line, id }].slice(-MOST_LINES));
  }

  function join(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const wanted = name.trim();
    if (!wanted || wanted === joined) return;
    channel.current?.leave();
    connection.current ??= connect({
      onStatus: setStatus,
      pass: () =>
        apiRequest<RealtimeAccess>(
          `/api/projects/${projectId}/realtime/token`,
          "Couldn't connect",
          { method: "POST" },
        ),
    });
    const next = connection.current.channel(wanted);
    channel.current = next;
    setJoined(wanted);
    setLines([]);
    next.on("*", ({ data, event: kind, from }) =>
      add({
        event: kind,
        from: from ? (from.user ?? "someone") : "your server",
        mine: false,
        text: typeof data === "string" ? data : JSON.stringify(data),
      }),
    );
    next.onMembers(setMembers);
    next.onError((error) => toast.error(error.message));
  }

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !channel.current) return;
    try {
      await channel.current.send("message", text);
      add({ event: "message", from: "you", mine: true, text });
      setDraft("");
    } catch (error) {
      toast.error(readableError(error, "It wasn't sent"));
    }
  }

  return (
    <DashCard>
      <DashCardHeader
        action={
          <span className="inline-flex items-center gap-2 text-[12px] text-muted-foreground">
            <StatusOrb
              label={STATUS[status].label}
              tone={STATUS[status].tone}
            />
            {STATUS[status].label}
          </span>
        }
        description="Open this page twice, or your app beside it, to see messages cross."
        icon={LiveZap}
        title="Try a channel"
      />
      <div className="grid gap-4 p-5">
        <form className="flex gap-2" onSubmit={join}>
          <Input
            aria-label="Channel"
            autoComplete="off"
            className={`${DASH_FIELD} max-w-xs font-geist-mono`}
            onChange={(event) => setName(event.target.value)}
            spellCheck={false}
            value={name}
          />
          <Button
            disabled={!name.trim() || name.trim() === joined}
            size="sm"
            type="submit"
            variant="raised"
          >
            {joined ? "Switch" : "Join"}
          </Button>
        </form>
        {joined ? (
          <>
            <div
              aria-live="polite"
              className="surface-inset flex h-56 flex-col-reverse overflow-y-auto rounded-tile p-3.5"
              role="log"
            >
              {lines.length ? (
                <ul className="grid gap-1.5 text-[13px]">
                  {lines.map((line) => (
                    <li className="flex min-w-0 gap-2" key={line.id}>
                      <span
                        className={
                          line.mine
                            ? "shrink-0 text-primary"
                            : "shrink-0 text-muted-foreground"
                        }
                      >
                        {line.from}
                      </span>
                      {line.event === "message" ? null : (
                        <code className="shrink-0 font-geist-mono text-[12px] text-muted-foreground">
                          {line.event}
                        </code>
                      )}
                      <span className="min-w-0 break-words">{line.text}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-auto text-[13px] text-muted-foreground">
                  Nothing said in {joined} since you joined.
                </p>
              )}
            </div>
            <form className="flex gap-2" onSubmit={send}>
              <Input
                aria-label="Message"
                autoComplete="off"
                className={DASH_FIELD}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={`Say something in ${joined}`}
                value={draft}
              />
              <Button
                data-icon-trigger
                disabled={!draft.trim() || status !== "connected"}
                size="sm"
                type="submit"
                variant="hero"
              >
                <LiveSend strokeWidth={2} />
                Send
              </Button>
            </form>
            <p className="text-[12.5px] text-muted-foreground">
              {members.length === 1
                ? "Only you are here."
                : `${members.length} connections here: ${members
                    .map((member) => member.user ?? "someone")
                    .slice(0, 8)
                    .join(", ")}`}
            </p>
          </>
        ) : null}
      </div>
    </DashCard>
  );
}
