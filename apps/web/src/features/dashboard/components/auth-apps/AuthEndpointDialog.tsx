"use client";

import { type ReactNode, useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import type { AnimatedIcon } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { readableError } from "@/lib/api/request.client";
import { AuthField } from "./AuthField";
import { authRequest } from "./auth-api";
import { SecretKeyReveal } from "./SecretKeyReveal";

/**
 * An address of the customer's own that we send signed requests to: where it
 * is, whether it works, and the secret that proves the requests are ours.
 */
export function AuthEndpointDialog({
  path,
  title,
  description,
  icon,
  placeholder,
  secretName,
  saved,
  body,
  children,
  testResult,
  replaceable = false,
  onClose,
  onChanged,
}: {
  /** Its address in the dashboard's API. */
  path: string;
  title: string;
  description: string;
  icon: AnimatedIcon;
  placeholder: string;
  /** What to call the secret on their server. */
  secretName: string;
  saved: { url: string; enabled: boolean } | null;
  /** What's saved besides the address. */
  body: Record<string, unknown>;
  /** The fields for that. */
  children?: ReactNode;
  /** A test's answer, in words. */
  testResult: (answer: unknown) => { good: boolean; text: string };
  /** The secret can be swapped for a new one. */
  replaceable?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [url, setUrl] = useState(saved?.url ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [tested, setTested] = useState<{ good: boolean; text: string } | null>(
    null,
  );
  /** Just added: its secret is on show, and there's nothing left to save. */
  const [added, setAdded] = useState(false);
  const isNew = saved === null;

  async function run(work: () => Promise<void>, fallback: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setTested(null);
    try {
      await work();
    } catch (error) {
      setProblem(readableError(error, fallback));
    } finally {
      setBusy(false);
    }
  }
  const showSecret = (method: "GET" | "POST") =>
    run(async () => {
      const found = await authRequest<{ secret: string }>(
        `${path}/secret`,
        "The secret didn't load",
        { method },
      );
      setSecret(found.secret);
    }, "The secret didn't load");

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const made = await authRequest<{ secret: string | null }>(
                path,
                "It wasn't saved",
                { body: { ...body, url: url.trim() }, method: "PUT" },
              );
              onChanged();
              // A new one's secret is shown before they go.
              if (!made.secret) return onClose();
              setSecret(made.secret);
              setAdded(true);
            }, "It wasn't saved");
          }}
        >
          <DashDialogHeader
            description={description}
            icon={icon}
            title={title}
          />
          <AuthField
            id="endpoint-url"
            label="Address"
            maxLength={2000}
            mono
            onChange={setUrl}
            placeholder={placeholder}
            required
            value={url}
          />
          {children}
          {secret ? (
            <div className="grid gap-2">
              <p className="text-[12.5px] text-muted-foreground">
                Keep this signing secret on your server as{" "}
                <code className="font-geist-mono text-[11.5px] text-foreground">
                  {secretName}
                </code>
                . It proves a request came from us.
              </p>
              <SecretKeyReveal value={secret} />
            </div>
          ) : null}
          {tested ? (
            <p
              className={
                tested.good
                  ? "text-[12.5px] text-emerald-700 dark:text-emerald-300"
                  : "text-[12.5px] text-destructive"
              }
              role="status"
            >
              {tested.text}
            </p>
          ) : null}
          {problem ? (
            <p className="text-[12.5px] text-destructive" role="alert">
              {problem}
            </p>
          ) : null}
          {isNew ? null : (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setTested(
                      testResult(
                        await authRequest<unknown>(
                          `${path}/test`,
                          "The test wasn't sent",
                          { method: "POST" },
                        ),
                      ),
                    );
                  }, "The test wasn't sent")
                }
                size="xs"
                type="button"
                variant="raised"
              >
                Send a test
              </Button>
              {secret ? (
                replaceable ? (
                  <Button
                    disabled={busy}
                    onClick={() => void showSecret("POST")}
                    size="xs"
                    type="button"
                    variant="danger"
                  >
                    Replace secret
                  </Button>
                ) : null
              ) : (
                <Button
                  disabled={busy}
                  onClick={() => void showSecret("GET")}
                  size="xs"
                  type="button"
                  variant="raised"
                >
                  Show secret
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await authRequest(path, "It wasn't removed", {
                      method: "DELETE",
                    });
                    onChanged();
                    onClose();
                  }, "It wasn't removed")
                }
                size="xs"
                type="button"
                variant="danger"
              >
                Remove
              </Button>
            </div>
          )}
          <DialogFooter className="gap-2">
            {added ? (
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
                  disabled={busy || !url.trim()}
                  size="sm"
                  type="submit"
                  variant="hero"
                >
                  {busy ? "One moment…" : "Save"}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
