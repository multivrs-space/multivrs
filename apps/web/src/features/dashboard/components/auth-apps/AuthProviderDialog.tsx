"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/CopyButton";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LivePlugZap } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  AuthAppDetail,
  AuthAppSettings,
  AuthProvider,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AUTH_PROVIDER_LABEL } from "./AuthProviderMark";
import { authRequest } from "./auth-api";

const CONSOLE: Record<AuthProvider, { href: string; name: string }> = {
  github: {
    href: "https://github.com/settings/developers",
    name: "GitHub's developer settings",
  },
  google: {
    href: "https://console.cloud.google.com/apis/credentials",
    name: "Google Cloud's credentials page",
  },
};

/** Save an app's own OAuth credentials for a provider, and turn it on. */
export function AuthProviderDialog({
  app,
  provider,
  onOpenChange,
  onDone,
}: {
  app: AuthAppDetail;
  provider: AuthProvider;
  onOpenChange: (open: boolean) => void;
  onDone: (methods: Partial<AuthAppSettings["methods"]>) => void;
}) {
  const router = useRouter();
  const setup = app.providers[provider];
  const label = AUTH_PROVIDER_LABEL[provider];
  const [clientId, setClientId] = useState(setup.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);

  async function run(kind: "save" | "remove", work: () => Promise<void>) {
    setBusy(kind);
    try {
      await work();
      router.refresh();
      onOpenChange(false);
    } catch (error) {
      toast.error(readableError(error, `${label} wasn't changed`));
    } finally {
      setBusy(null);
    }
  }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!clientId.trim() || !clientSecret.trim() || busy) return;
    void run("save", async () => {
      await authRequest(
        `/${app.id}/providers/${provider}`,
        `${label} wasn't saved`,
        { body: { clientId, clientSecret }, method: "PUT" },
      );
      const settings = await authRequest<AuthAppSettings>(
        `/${app.id}/settings`,
        `Credentials are saved, but ${label} wasn't turned on`,
        { body: { methods: { [provider]: true } }, method: "PATCH" },
      );
      onDone(settings.methods);
      toast.success(`${label} is on`);
    });
  }

  function remove() {
    void run("remove", async () => {
      onDone(
        await authRequest<AuthAppSettings["methods"]>(
          `/${app.id}/providers/${provider}`,
          "The credentials weren't removed",
          { method: "DELETE" },
        ),
      );
      toast.success(`Your ${label} credentials were removed`);
    });
  }

  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className={DASH_DIALOG}>
        <form className="grid min-w-0 gap-5" onSubmit={save}>
          <DashDialogHeader
            description={
              <>
                Create an OAuth app in{" "}
                <a
                  className="text-foreground underline underline-offset-4"
                  href={CONSOLE[provider].href}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {CONSOLE[provider].name}
                </a>
                , give it this callback URL, then paste what it gives you.
              </>
            }
            icon={LivePlugZap}
            title={`Set up ${label}`}
          />
          <div className="grid min-w-0 gap-2">
            <p className="text-xs font-medium">Callback URL</p>
            <div className="flex min-w-0 items-center gap-1 rounded-control border border-hairline bg-foreground/[0.03] py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 truncate font-geist-mono text-[12px]">
                {setup.callbackUrl}
              </code>
              <CopyButton text={setup.callbackUrl} />
            </div>
          </div>
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="provider-client-id">
              Client ID
            </Label>
            <Input
              autoComplete="off"
              className={`${DASH_FIELD} font-geist-mono`}
              id="provider-client-id"
              onChange={(event) => setClientId(event.target.value)}
              required
              spellCheck={false}
              value={clientId}
            />
          </div>
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="provider-client-secret">
              Client secret
            </Label>
            <Input
              autoComplete="off"
              className={`${DASH_FIELD} font-geist-mono`}
              id="provider-client-secret"
              onChange={(event) => setClientSecret(event.target.value)}
              placeholder={
                setup.source === "own"
                  ? "Saved. Enter a new one to replace it"
                  : ""
              }
              required
              spellCheck={false}
              type="password"
              value={clientSecret}
            />
            <p className="text-[12px] text-muted-foreground">
              Stored encrypted and never shown again.
            </p>
          </div>
          <DialogFooter className="gap-2">
            {setup.source === "own" ? (
              <Button
                className="sm:mr-auto"
                disabled={busy !== null}
                onClick={remove}
                size="sm"
                type="button"
                variant="danger"
              >
                {busy === "remove" ? "Removing…" : "Remove"}
              </Button>
            ) : null}
            <Button
              disabled={busy !== null}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="quiet"
            >
              Cancel
            </Button>
            <Button
              disabled={
                busy !== null || !clientId.trim() || !clientSecret.trim()
              }
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy === "save" ? "Saving…" : "Save and turn on"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
