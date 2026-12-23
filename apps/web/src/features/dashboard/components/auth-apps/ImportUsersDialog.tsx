"use client";

import { useRef, useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { LiveFileUp } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import {
  type ReadUsers,
  readUsers,
} from "@/features/dashboard/lib/import-users";
import type { AuthImportResult } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { authRequest } from "./auth-api";

const AT_ONCE = 100;
const MOST_BYTES = 50 * 1024 * 1024;

interface Skipped {
  who: string;
  reason: string;
}

/** Bring people over from another service, from the file it exports. */
export function ImportUsersDialog({
  appId,
  onClose,
  onImported,
}: {
  appId: string;
  onClose: () => void;
  onImported: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; read: ReadUsers } | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  /** How many have been sent so far, while it runs and after. */
  const [sent, setSent] = useState<number | null>(null);
  const [created, setCreated] = useState(0);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const total = file?.read.people.length ?? 0;
  const busy = sent !== null && sent < total && !problem;
  const done = sent !== null && sent >= total;

  async function choose(chosen: File | undefined) {
    if (!chosen) return;
    setProblem(null);
    setSent(null);
    setCreated(0);
    setSkipped([]);
    setFile(null);
    if (chosen.size > MOST_BYTES) {
      setProblem("Use a file up to 50 MB. Split a bigger one in parts.");
      return;
    }
    try {
      setFile({ name: chosen.name, read: readUsers(await chosen.text()) });
    } catch (error) {
      setProblem(
        error instanceof Error ? error.message : "We can't read that.",
      );
    }
  }

  async function run() {
    if (!file || busy) return;
    const { people } = file.read;
    setProblem(null);
    // After a failure it goes on from where it stopped.
    let from = sent ?? 0;
    setSent(from);
    while (from < people.length) {
      const part = people.slice(from, from + AT_ONCE);
      try {
        const result = await authRequest<AuthImportResult>(
          `/${appId}/users/import`,
          "The import stopped",
          { body: { users: part }, method: "POST" },
        );
        setCreated((count) => count + result.created.length);
        const left = result.skipped.map(({ index, reason }) => {
          const one = part[index];
          const who = one?.email ?? one?.username ?? one?.external_id;
          return { reason, who: who ?? `Number ${from + index + 1}` };
        });
        setSkipped((all) => [...all, ...left]);
      } catch (error) {
        setProblem(readableError(error, "The import stopped"));
        onImported();
        return;
      }
      from += part.length;
      setSent(from);
    }
    onImported();
  }

  function saveSkipped() {
    const cell = (value: string) => {
      // A spreadsheet would run one that starts like a formula.
      const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
      return `"${safe.replaceAll('"', '""')}"`;
    };
    const lines = skipped.map(
      ({ who, reason }) => `${cell(who)},${cell(reason)}`,
    );
    const url = URL.createObjectURL(
      new Blob([["who,reason", ...lines].join("\r\n")], { type: "text/csv" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "not-imported.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <div className="grid min-w-0 gap-5">
          <DashDialogHeader
            description="Use the CSV or JSON file your last service exports. Nobody gets an email, and no webhooks are sent."
            icon={LiveFileUp}
            title="Import users"
          />
          <input
            accept=".csv,.json,.jsonl,.ndjson,text/csv,application/json"
            aria-label="File of users"
            className="sr-only"
            onChange={(event) => {
              void choose(event.target.files?.[0]);
              event.target.value = "";
            }}
            ref={picker}
            tabIndex={-1}
            type="file"
          />
          {file ? (
            <div className="grid gap-3 rounded-tile border border-hairline p-4 text-[13px]">
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate font-medium">{file.name}</p>
                {sent === null ? (
                  <Button
                    onClick={() => picker.current?.click()}
                    size="xs"
                    type="button"
                    variant="raised"
                  >
                    Change
                  </Button>
                ) : null}
              </div>
              {sent === null ? (
                <Found read={file.read} />
              ) : (
                <div className="grid gap-2" role="status">
                  <div className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.08]">
                    <div
                      className="h-full rounded-full bg-foreground transition-[width]"
                      style={{ width: `${(sent / total) * 100}%` }}
                    />
                  </div>
                  <p className="text-muted-foreground">
                    {done ? "Finished. " : ""}
                    {created.toLocaleString("en-GB")} of{" "}
                    {total.toLocaleString("en-GB")} brought over
                    {skipped.length
                      ? `, ${skipped.length.toLocaleString("en-GB")} left out`
                      : ""}
                    .
                  </p>
                </div>
              )}
            </div>
          ) : (
            <Button
              className="justify-self-start"
              onClick={() => picker.current?.click()}
              size="sm"
              type="button"
              variant="raised"
            >
              Choose a file
            </Button>
          )}
          {skipped.length ? (
            <div className="rounded-tile border border-hairline p-3.5 text-[12.5px]">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">Left out</p>
                <Button
                  onClick={saveSkipped}
                  size="xs"
                  type="button"
                  variant="raised"
                >
                  Save as CSV
                </Button>
              </div>
              <ul className="mt-1.5 grid max-h-36 gap-1 overflow-y-auto text-muted-foreground">
                {skipped.slice(0, 100).map(({ who, reason }, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: only ever added to, and names can repeat
                  <li key={index}>
                    <span className="text-foreground">{who}</span>: {reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {problem ? (
            <p className="text-[12.5px] text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
          <DialogFooter className="gap-2">
            {done ? (
              <Button onClick={onClose} size="sm" type="button" variant="hero">
                Done
              </Button>
            ) : (
              <>
                <Button
                  disabled={busy}
                  onClick={onClose}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Cancel
                </Button>
                <Button
                  disabled={!file || busy}
                  onClick={() => void run()}
                  size="sm"
                  type="button"
                  variant="hero"
                >
                  {busy
                    ? "Importing…"
                    : sent !== null
                      ? "Go on"
                      : total
                        ? `Import ${total.toLocaleString("en-GB")} ${total === 1 ? "person" : "people"}`
                        : "Import"}
                </Button>
              </>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** What was understood, before anything is sent. */
function Found({ read }: { read: ReadUsers }) {
  const { people, passwords, ignored } = read;
  const first = people[0];
  const lines = [
    `${people.length.toLocaleString("en-GB")} ${people.length === 1 ? "person" : "people"}, ${passwords ? `${passwords.toLocaleString("en-GB")} with a password` : "none with a password"}.`,
    passwords < people.length
      ? "Those without one sign in with a code, or choose a new password."
      : null,
    first
      ? `The first is ${first.email ?? first.username ?? first.external_id ?? "someone without a name"}.`
      : null,
    ignored.length ? `Not used: ${ignored.slice(0, 12).join(", ")}.` : null,
  ];
  return (
    <ul className="grid gap-1 text-muted-foreground">
      {lines.flatMap((line) => (line ? <li key={line}>{line}</li> : []))}
    </ul>
  );
}
