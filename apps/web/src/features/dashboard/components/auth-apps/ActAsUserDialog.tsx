"use client";

import { useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import {
  DASH_DIALOG,
  DASH_FIELD,
  DASH_MENU,
} from "@/components/dashboard/menu";
import { LiveUserRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { readableError } from "@/lib/api/request.client";
import { authRequest } from "./auth-api";

const LENGTHS = [
  { label: "15 minutes", value: "15" },
  { label: "1 hour", value: "60" },
  { label: "8 hours", value: "480" },
];

/** See the app as one of its users does, to help them. */
export function ActAsUserDialog({
  path,
  name,
  onClose,
}: {
  /** The user's address in the API. */
  path: string;
  name: string;
  onClose: () => void;
}) {
  const [minutes, setMinutes] = useState("60");
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setProblem(null);
    try {
      const made = await authRequest<{ url: string }>(
        `${path}/act-as`,
        "The link wasn't made",
        { body: { minutes: Number(minutes) }, method: "POST" },
      );
      setUrl(made.url);
    } catch (error) {
      setProblem(readableError(error, "The link wasn't made"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <div className="grid min-w-0 gap-5">
          <DashDialogHeader
            description={
              url
                ? "The link works once, in the next ten minutes. Open it in a private window to stay signed in as yourself in this one."
                : "You see the app as they do, and can't change their account. The app's log keeps your email address with everything you open."
            }
            icon={LiveUserRound}
            title={`Sign in as ${name}`}
          />
          {url ? (
            <div className="flex min-w-0 items-center rounded-tile border border-border/60 bg-foreground/[0.02]">
              <code className="min-w-0 flex-1 truncate p-3.5 font-geist-mono text-[12px]">
                {url}
              </code>
              <CopyButton className="m-2 shrink-0" text={url} />
            </div>
          ) : (
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor="act-as-minutes">
                Sign me out after
              </Label>
              <Select onValueChange={setMinutes} value={minutes}>
                <SelectTrigger
                  className={`${DASH_FIELD} w-full`}
                  id="act-as-minutes"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {LENGTHS.map(({ label, value }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {problem ? (
            <p className="text-[12.5px] text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
          <DialogFooter className="gap-2">
            <Button
              disabled={busy}
              onClick={onClose}
              size="sm"
              type="button"
              variant="quiet"
            >
              {url ? "Close" : "Cancel"}
            </Button>
            {url ? (
              <a
                className={buttonVariants({
                  className: "rounded-full",
                  size: "sm",
                  variant: "hero",
                })}
                href={url}
                onClick={onClose}
                rel="noreferrer"
                target="_blank"
              >
                Open here
              </a>
            ) : (
              <Button
                disabled={busy}
                onClick={() => void make()}
                size="sm"
                type="button"
                variant="hero"
              >
                {busy ? "Making the link…" : "Make the link"}
              </Button>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
