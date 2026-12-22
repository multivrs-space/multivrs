"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/CopyButton";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { LivePlugZap } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import type {
  AuthAppDetail,
  AuthAppSettings,
  AuthProviderSetup,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import {
  AuthCustomProviderFields,
  type CustomProviderDraft,
  draftOf,
} from "./AuthCustomProviderFields";
import { AuthField } from "./AuthField";
import { authRequest } from "./auth-api";
import {
  OPTION_FIELD,
  PROVIDER_CONSOLE,
  PROVIDER_NOTE,
} from "./auth-provider-help";

function customId(name: string): string {
  const short = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `custom_${short || "provider"}`;
}

/** Save an app's own credentials for a provider, and turn it on. */
export function AuthProviderDialog({
  app,
  provider,
  methods,
  onOpenChange,
  onDone,
}: {
  app: AuthAppDetail;
  /** `custom` to describe a new one. */
  provider: AuthProviderSetup | "custom";
  methods: AuthAppSettings["methods"];
  onOpenChange: (open: boolean) => void;
  onDone: (methods: Partial<AuthAppSettings["methods"]>) => void;
}) {
  const router = useRouter();
  const setup = provider === "custom" ? null : provider;
  const [draft, setDraft] = useState<CustomProviderDraft | null>(() => {
    if (!setup) return draftOf();
    const known = app.settings.custom_providers?.find(
      ({ id }) => id === setup.id,
    );
    return known ? draftOf(known) : null;
  });
  const id = setup?.id ?? customId(draft?.name ?? "");
  const label = draft?.name.trim() || setup?.label || "Provider";
  const place = PROVIDER_CONSOLE[id];
  const callbackUrl =
    setup?.callbackUrl ?? `${app.issuer}/oauth/${id}/callback`;
  const saved = setup?.source === "own";
  const [clientId, setClientId] = useState(setup?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [options, setOptions] = useState(setup?.options ?? {});
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const ready = clientId.trim() !== "" && (saved || clientSecret.trim() !== "");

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
    if (!ready || busy) return;
    if (!setup && app.providers.some((other) => other.id === id)) {
      toast.error("Another provider has that name already");
      return;
    }
    let custom: Omit<CustomProviderDraft, "by"> | undefined;
    if (draft) {
      const { by, ...rest } = draft;
      custom = { ...rest, issuer: by === "issuer" ? rest.issuer : null };
    }
    void run("save", async () => {
      await authRequest(`/${app.id}/providers/${id}`, `${label} wasn't saved`, {
        body: {
          clientId,
          clientSecret: clientSecret.trim() || undefined,
          custom,
          options,
        },
        method: "PUT",
      });
      const settings = await authRequest<AuthAppSettings>(
        `/${app.id}/settings`,
        `Credentials are saved, but ${label} wasn't turned on`,
        {
          body: { methods: providerSwitch(methods, id, true) },
          method: "PATCH",
        },
      );
      onDone(settings.methods);
      toast.success(`${label} is on`);
    });
  }

  function remove() {
    void run("remove", async () => {
      onDone(
        await authRequest<AuthAppSettings["methods"]>(
          `/${app.id}/providers/${id}`,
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
              place ? (
                <>
                  Create an OAuth app in{" "}
                  <a
                    className="text-foreground underline underline-offset-4"
                    href={place.href}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {place.name}
                  </a>
                  , give it this callback URL, then paste what it gives you.{" "}
                  {PROVIDER_NOTE[id]}
                </>
              ) : (
                "Make an OAuth client there, give it this callback URL, then paste what it gives you."
              )
            }
            icon={LivePlugZap}
            title={setup ? `Set up ${label}` : "Add your own provider"}
          />
          {draft ? (
            <AuthCustomProviderFields
              draft={draft}
              onChange={(change) => setDraft({ ...draft, ...change })}
            />
          ) : null}
          <div className="grid min-w-0 gap-2">
            <p className="text-xs font-medium">Callback URL</p>
            <div className="flex min-w-0 items-center gap-1 rounded-control border border-hairline bg-foreground/[0.03] py-1 pr-1 pl-3">
              <code className="min-w-0 flex-1 truncate font-geist-mono text-[12px]">
                {callbackUrl}
              </code>
              <CopyButton text={callbackUrl} />
            </div>
          </div>
          <AuthField
            id="provider-client-id"
            label={id === "apple" ? "Services ID" : "Client ID"}
            mono
            onChange={setClientId}
            required
            value={clientId}
          />
          {setup?.needs.map((name) => (
            <AuthField
              hint={OPTION_FIELD[name]?.hint}
              id={`provider-${name}`}
              key={name}
              label={OPTION_FIELD[name]?.label ?? name}
              mono
              onChange={(value) =>
                setOptions((current) => ({ ...current, [name]: value }))
              }
              optional={OPTION_FIELD[name]?.optional}
              required={!OPTION_FIELD[name]?.optional}
              value={options[name] ?? ""}
            />
          ))}
          <AuthField
            hint={
              id === "apple"
                ? "Everything in the .p8 file. Stored encrypted and never shown again."
                : "Stored encrypted and never shown again."
            }
            id="provider-client-secret"
            label={id === "apple" ? "Private key" : "Client secret"}
            lines={id === "apple" ? 4 : undefined}
            mono
            onChange={setClientSecret}
            placeholder={
              saved ? "Saved. Enter a new one to replace it" : undefined
            }
            required={!saved}
            type="password"
            value={clientSecret}
          />
          <DialogFooter className="gap-2">
            {saved ? (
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
              disabled={busy !== null || !ready}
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

/** The change that turns one provider on or off, leaving the others be. */
export function providerSwitch(
  methods: AuthAppSettings["methods"],
  id: string,
  on: boolean,
): Partial<AuthAppSettings["methods"]> {
  if (id === "google" || id === "github") return { [id]: on };
  const others = (methods.social ?? []).filter((other) => other !== id);
  return { social: on ? [...others, id] : others };
}

export function providerIsOn(
  methods: AuthAppSettings["methods"],
  id: string,
): boolean {
  return id === "google" || id === "github"
    ? methods[id]
    : (methods.social ?? []).includes(id);
}
