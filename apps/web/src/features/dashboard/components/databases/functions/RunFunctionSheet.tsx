"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { DeployedFunction } from "@/features/dashboard/types/database-functions.types";
import { readableError } from "@/lib/api/request.client";
import { geistMono } from "@/lib/dashboard-fonts";
import { exampleOf } from "./function-args";

const WHAT = {
  query: "It only reads, so running it changes nothing.",
  mutation: "It changes this database's real data.",
  action: "It does whatever it does outside too, like sending email.",
  http: "",
};

/** Run one with arguments of your own and see what it gives back. */
export function RunFunctionSheet({
  onClose,
  path,
  which,
}: {
  onClose: () => void;
  path: string;
  which: DeployedFunction;
}) {
  const [args, setArgs] = useState(() =>
    JSON.stringify(exampleOf(which.args) ?? {}, null, 2),
  );
  const [as, setAs] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<
    { value: string; ms: number } | { problem: string } | null
  >(null);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    let given: unknown;
    try {
      given = JSON.parse(args.trim() || "{}");
    } catch (error) {
      setResult({
        problem: `The arguments aren't JSON. ${readableError(error, "")}`,
      });
      return;
    }
    setBusy(true);
    const started = performance.now();
    try {
      const { value } = await apiRequest<{ value?: unknown }>(
        `${path}/run`,
        "It didn't run",
        {
          body: { args: given, as: as.trim() || undefined, name: which.name },
          method: "POST",
        },
      );
      setResult({
        ms: Math.round(performance.now() - started),
        value: JSON.stringify(value ?? null, null, 2),
      });
    } catch (error) {
      setResult({ problem: readableError(error, "It didn't run") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open>
      <SheetContent
        className={`${geistMono.variable} dashboard-surface w-full border-hairline bg-ink font-hanken sm:max-w-xl`}
        side="right"
      >
        <form className="flex h-full min-h-0 flex-col" onSubmit={run}>
          <SheetHeader className="border-b border-hairline">
            <SheetTitle className="truncate font-geist-mono">
              {which.name}
            </SheetTitle>
            <SheetDescription className="text-[12.5px]">
              {WHAT[which.kind]}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-6">
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor="function-args">
                Arguments
              </Label>
              <Textarea
                className={`${DASH_FIELD} min-h-36 resize-y py-3 font-geist-mono text-[12.5px] leading-relaxed`}
                id="function-args"
                onChange={(event) => setArgs(event.target.value)}
                spellCheck={false}
                value={args}
              />
            </div>
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor="function-as">
                Run as
              </Label>
              <Input
                autoComplete="off"
                className={`${DASH_FIELD} font-geist-mono`}
                id="function-as"
                onChange={(event) => setAs(event.target.value)}
                placeholder="A person's id, or empty for nobody"
                spellCheck={false}
                value={as}
              />
            </div>
            {result ? (
              <div aria-live="polite" className="grid min-w-0 gap-2">
                <p className="text-xs font-medium">
                  {"problem" in result
                    ? "It failed"
                    : `It returned, after ${result.ms.toLocaleString("en-US")} ms from here`}
                </p>
                <pre
                  className={`overflow-x-auto rounded-tile border border-border/60 bg-foreground/[0.02] p-3.5 font-geist-mono text-[12px] leading-relaxed ${"problem" in result ? "whitespace-pre-wrap text-rose-700 dark:text-rose-300" : ""}`}
                >
                  {"problem" in result ? result.problem : result.value}
                </pre>
              </div>
            ) : null}
          </div>
          <SheetFooter className="flex-row justify-end border-t border-hairline">
            <Button onClick={onClose} size="sm" type="button" variant="quiet">
              Close
            </Button>
            <Button disabled={busy} size="sm" type="submit" variant="hero">
              {busy ? "Running…" : "Run"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
