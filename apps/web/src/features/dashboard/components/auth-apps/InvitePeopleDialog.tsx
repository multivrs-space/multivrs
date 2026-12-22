"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LiveMailPlus } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type {
  AuthAppDetail,
  AuthInviteResult,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { cn } from "@/lib/utils";
import { hasPages } from "./AuthPages";
import { authRequest } from "./auth-api";

const MOST = 50;

/** Send invitations and say what happened. Resolves to the result, or null. */
export async function sendInvitations(
  appId: string,
  emails: string[],
): Promise<AuthInviteResult | null> {
  const fallback = "The invitations weren't sent";
  try {
    const result = await authRequest<AuthInviteResult>(
      `/${appId}/invitations`,
      fallback,
      { body: { emails }, method: "POST" },
    );
    const [first] = result.invited;
    if (first) {
      toast.success(
        result.invited.length === 1
          ? `Invitation sent to ${first}`
          : `${result.invited.length} invitations sent`,
      );
    }
    return result;
  } catch (error) {
    toast.error(readableError(error, fallback));
    return null;
  }
}

/** Addresses typed or pasted any way: lines, commas or spaces. */
export function parseEmails(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,;]+/)
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function InvitePeopleDialog({
  app,
  open,
  onOpenChange,
  onSent,
}: {
  app: AuthAppDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState<AuthInviteResult["skipped"]>([]);
  const emails = parseEmails(text);
  // The link in the email opens there.
  const ready = hasPages(app) || Boolean(app.settings.pages?.sign_up_url);
  const tooMany = emails.length > MOST;

  function change(next: boolean) {
    if (busy) return;
    if (!next) {
      setText("");
      setSkipped([]);
    }
    onOpenChange(next);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!emails.length || tooMany || busy || !ready) return;
    setBusy(true);
    const result = await sendInvitations(app.id, emails);
    setBusy(false);
    if (!result) return;
    if (result.invited.length) onSent();
    if (result.skipped.length) {
      // Leave only what needs another look.
      setSkipped(result.skipped);
      setText(result.skipped.map(({ email }) => email).join("\n"));
    } else {
      setText("");
      setSkipped([]);
      onOpenChange(false);
    }
  }

  return (
    <Dialog onOpenChange={change} open={open}>
      <DialogContent className={DASH_DIALOG}>
        <form className="grid gap-5" onSubmit={submit}>
          <DashDialogHeader
            description="Each person gets an email with a link to create their account. It works for that address only."
            icon={LiveMailPlus}
            title="Invite people"
          />
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="invite-emails">
              Email addresses
            </Label>
            <Textarea
              aria-describedby="invite-hint"
              aria-invalid={tooMany}
              autoFocus
              className={cn(
                DASH_FIELD,
                "h-auto max-h-60 min-h-28 py-2.5 font-geist-mono md:text-[12.5px]",
              )}
              id="invite-emails"
              onChange={(event) => {
                setText(event.target.value);
                setSkipped([]);
              }}
              placeholder={"ada@example.com\ngrace@example.com"}
              spellCheck={false}
              value={text}
            />
            <p
              className={cn(
                "text-[12px]",
                tooMany ? "text-destructive" : "text-muted-foreground",
              )}
              id="invite-hint"
            >
              {tooMany
                ? `That's ${emails.length}. Invite up to ${MOST} at a time.`
                : "One per line, or separated by commas."}
            </p>
          </div>
          {skipped.length ? (
            <div
              className="rounded-tile border border-hairline p-3.5 text-[12.5px]"
              role="alert"
            >
              <p className="font-medium">
                {skipped.length === 1
                  ? "This one wasn't invited"
                  : "These weren't invited"}
              </p>
              <ul className="mt-1.5 grid max-h-32 gap-1 overflow-y-auto text-muted-foreground">
                {skipped.map(({ email, reason }) => (
                  <li key={email}>
                    <span className="text-foreground">{email}</span>: {reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {ready ? null : (
            <p className="text-[12.5px] text-amber-700 dark:text-amber-300">
              Invitations open your app's sign-up page. Add its address under
              Keys and URLs first.
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button
              disabled={busy}
              onClick={() => change(false)}
              size="sm"
              type="button"
              variant="quiet"
            >
              {skipped.length ? "Close" : "Cancel"}
            </Button>
            <Button
              disabled={!emails.length || tooMany || busy || !ready}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy
                ? "Sending…"
                : emails.length > 1
                  ? `Send ${emails.length} invitations`
                  : "Send invitation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
