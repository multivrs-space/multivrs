"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import {
  LiveKeyRound,
  LiveLink,
  LiveNetwork,
  LivePlus,
  LiveTrash,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  AuthAppDetail,
  AuthSecretKey,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { AuthDomainCard } from "./AuthDomainCard";
import { AuthPages } from "./AuthPages";
import { authRequest, useAuthResource, useAuthSettings } from "./auth-api";
import { AUTH_KEY_PREFIX } from "./auth-keys";
import { SecretKeyReveal } from "./SecretKeyReveal";

/** Everything an app's code needs: who we are, where to return, and its keys. */
export function AuthConnect({ app }: { app: AuthAppDetail }) {
  return (
    <>
      <SettingsCard id="app">
        <SettingsCardBody
          description="Safe to share. The issuer is also what any OpenID Connect library asks for."
          icon={LiveNetwork}
          title="Your app"
        >
          <dl className="grid gap-1">
            <Value label="Issuer" value={app.issuer} />
            <Value label="Client ID" value={app.id} />
          </dl>
        </SettingsCardBody>
      </SettingsCard>
      <AuthDomainCard app={app} />
      <AuthPages app={app} />
      <RedirectUrls app={app} />
      <SecretKeys app={app} />
    </>
  );
}

function Value({ label, value }: { label: string; value: string }) {
  return (
    <div className="-mx-3 flex min-w-0 items-center justify-between gap-2 rounded-tile px-3 py-2 hover:bg-foreground/[0.03]">
      <div className="min-w-0">
        <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
        <dd className="truncate font-geist-mono text-[13px]">{value}</dd>
      </div>
      <CopyButton className="shrink-0" text={value} />
    </div>
  );
}

function urlProblem(url: string, existing: string[]): string | null {
  if (existing.includes(url)) return "That address is already on the list.";
  if (url.includes("#")) return "Leave out the part after #.";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Enter a full address, starting with https://.";
  }
  const local =
    ["localhost", "127.0.0.1"].includes(parsed.hostname) ||
    parsed.hostname.endsWith(".localhost");
  return parsed.protocol === "http:" && !local
    ? "Use https. Plain http only works for localhost."
    : null;
}

function RedirectUrls({ app }: { app: AuthAppDetail }) {
  const { busy, save } = useAuthSettings(app.id);
  const [urls, setUrls] = useState(app.settings.allowed_redirect_urls);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  async function store(next: string[], done: string) {
    const saved = await save({ allowed_redirect_urls: next }, done);
    if (saved) setUrls(saved.allowed_redirect_urls);
    return saved !== null;
  }

  async function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = draft.trim();
    if (!url || busy) return;
    const found = urlProblem(url, urls);
    setProblem(found);
    if (!found && (await store([...urls, url], "Address added"))) setDraft("");
  }

  return (
    <SettingsCard id="redirect-urls">
      <SettingsCardBody
        description="Where people may be sent after signing in. Each must match exactly, so nobody can send your users somewhere else. With our packages it's your site's address followed by /api/auth/callback."
        icon={LiveLink}
        title="Redirect URLs"
      >
        <div className="grid grid-cols-1 gap-4">
          {urls.length ? (
            <ul className="divide-y divide-hairline rounded-tile border border-hairline">
              {urls.map((url) => (
                <li
                  className="flex min-w-0 items-center gap-2 py-1.5 pr-1.5 pl-3.5"
                  key={url}
                >
                  <code className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
                    {url}
                  </code>
                  <Button
                    aria-label={`Remove ${url}`}
                    data-icon-trigger
                    disabled={busy}
                    onClick={() =>
                      void store(
                        urls.filter((other) => other !== url),
                        "Address removed",
                      )
                    }
                    size="icon-sm"
                    variant="quiet"
                  >
                    <LiveTrash className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : app.environment === "development" ? (
            <p className="text-[13px] text-muted-foreground">
              Any address on localhost already works here. Add one only for a
              test site online.
            </p>
          ) : (
            <p className="text-[13px] text-amber-700 dark:text-amber-300">
              Add at least one, or your app can't complete a sign-in.
            </p>
          )}
          <form className="grid gap-2" onSubmit={add}>
            <div className="flex gap-2">
              <Input
                aria-describedby={problem ? "redirect-problem" : undefined}
                aria-invalid={Boolean(problem)}
                aria-label="New redirect URL"
                autoComplete="off"
                className={`${DASH_FIELD} font-geist-mono`}
                inputMode="url"
                onChange={(event) => {
                  setDraft(event.target.value);
                  setProblem(null);
                }}
                placeholder="https://example.com/api/auth/callback"
                spellCheck={false}
                value={draft}
              />
              <Button
                disabled={busy || !draft.trim()}
                size="sm"
                type="submit"
                variant="raised"
              >
                Add
              </Button>
            </div>
            {problem ? (
              <p
                className="text-[12px] text-destructive"
                id="redirect-problem"
                role="alert"
              >
                {problem}
              </p>
            ) : null}
          </form>
        </div>
      </SettingsCardBody>
      <SettingsCardFooter
        helperText={
          <>
            One login for all your subdomains? Set{" "}
            <code className="font-geist-mono text-[11.5px] break-all">
              MULTIVRS_AUTH_COOKIE_DOMAIN
            </code>{" "}
            to your domain, such as example.com, on every site. Only do this if
            you control every subdomain. Sites on different domains can share it
            too: list the others in{" "}
            <code className="font-geist-mono text-[11.5px] break-all">
              MULTIVRS_AUTH_SITES
            </code>{" "}
            on your main site, and set{" "}
            <code className="font-geist-mono text-[11.5px] break-all">
              MULTIVRS_AUTH_MAIN_SITE
            </code>{" "}
            on each of them.
          </>
        }
      />
    </SettingsCard>
  );
}

function SecretKeys({ app }: { app: AuthAppDetail }) {
  const { data, error, reload } = useAuthResource<AuthSecretKey[]>(
    `/${app.id}/keys`,
    "The keys didn't load",
  );
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<AuthSecretKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    try {
      await authRequest(
        `/${app.id}/keys/${revoking.id}`,
        "The key wasn't revoked",
        { method: "DELETE" },
      );
      toast.success(`The key ending ${revoking.hint} no longer works`);
      setRevoking(null);
      reload();
    } catch (failure) {
      toast.error(readableError(failure, "The key wasn't revoked"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="secret-keys">
      <SettingsCardBody
        description="Your server uses one to finish sign-ins and manage users. Never put it in a browser or a public repository. To replace one, make a new key, deploy it, then revoke the old one."
        icon={LiveKeyRound}
        title="Secret keys"
      >
        {error ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {error}
          </p>
        ) : !data ? (
          <span className="skeleton block h-12 w-full rounded-tile" />
        ) : data.length ? (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {data.map((key) => (
              <li
                className="flex items-center gap-3 py-2 pr-2 pl-3.5"
                key={key.id}
              >
                <code className="font-geist-mono text-[12.5px]">
                  {AUTH_KEY_PREFIX[app.environment]}••••{key.hint}
                </code>
                <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                  created {relativeTime(key.createdAt)}
                </span>
                <Button
                  onClick={() => setRevoking(key)}
                  size="xs"
                  variant="danger"
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-amber-700 dark:text-amber-300">
            There are no working keys, so your app can't finish sign-ins.
          </p>
        )}
      </SettingsCardBody>
      <SettingsCardFooter
        action={
          <Button
            data-icon-trigger
            onClick={() => setCreating(true)}
            size="sm"
            variant="raised"
          >
            <LivePlus strokeWidth={2} />
            New key
          </Button>
        }
        helperText="Only the last characters are kept; we can't show a key twice."
      />
      {creating ? (
        <NewKeyDialog
          app={app}
          onClose={() => {
            setCreating(false);
            reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Revoke key"
        description="Anything still using it stops working straight away: people won't be able to sign in through that server until it has another key."
        onConfirm={() => void revoke()}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        open={revoking !== null}
        title={`Revoke the key ending ${revoking?.hint ?? ""}?`}
      />
    </SettingsCard>
  );
}

function NewKeyDialog({
  app,
  onClose,
}: {
  app: AuthAppDetail;
  onClose: () => void;
}) {
  const [saveToProject, setSaveToProject] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{
    secretKey: string;
    savedToProject: boolean;
  } | null>(null);

  async function create() {
    setBusy(true);
    try {
      const key = await authRequest<{
        secretKey: string;
        savedToProject: boolean;
      }>(`/${app.id}/keys`, "The key wasn't created", {
        body: { saveToProject },
        method: "POST",
      });
      setCreated(key);
      if (saveToProject && !key.savedToProject) {
        toast.error("The key works, but it wasn't saved to the project");
      }
    } catch (error) {
      toast.error(readableError(error, "The key wasn't created"));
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
      <DialogContent
        className={DASH_DIALOG}
        onInteractOutside={(event) => {
          // A stray click must not lose the only sight of the key.
          if (created) event.preventDefault();
        }}
      >
        <div className="grid min-w-0 gap-5">
          <DashDialogHeader
            description={
              created
                ? created.savedToProject
                  ? `Saved to ${app.project?.name} as MULTIVRS_AUTH_SECRET_KEY for its next deployment. Copy it now if you need it elsewhere; it isn't shown again.`
                  : "Copy it now; it isn't shown again."
                : "Your other keys keep working until you revoke them."
            }
            icon={LiveKeyRound}
            title={created ? "Your new secret key" : "New secret key"}
          />
          {created ? (
            <SecretKeyReveal value={created.secretKey} />
          ) : app.project && app.environment === "production" ? (
            <div className="flex items-start justify-between gap-4 rounded-tile border border-border/60 p-3.5">
              <div className="min-w-0">
                <p className="text-[13px] font-medium">
                  Save to {app.project.name}
                </p>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  Replaces its MULTIVRS_AUTH_SECRET_KEY variable. Used from its
                  next production deployment.
                </p>
              </div>
              <Switch
                aria-label={`Save to ${app.project.name}`}
                checked={saveToProject}
                onCheckedChange={setSaveToProject}
              />
            </div>
          ) : null}
          <DialogFooter className="gap-2">
            {created ? (
              <Button onClick={onClose} size="sm" variant="hero">
                I've copied it
              </Button>
            ) : (
              <>
                <Button
                  disabled={busy}
                  onClick={onClose}
                  size="sm"
                  variant="quiet"
                >
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void create()}
                  size="sm"
                  variant="hero"
                >
                  {busy ? "Creating…" : "Create key"}
                </Button>
              </>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
