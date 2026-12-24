"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveGlobe, LiveRefresh } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SettingsBadge,
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthAppDetail,
  AuthDomain,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import { authRequest, useAuthResource } from "./auth-api";

/** The sign-in pages at an address of the developer's own. */
export function AuthDomainCard({ app }: { app: AuthAppDetail }) {
  const router = useRouter();
  const path = `/${app.id}/domain`;
  const loaded = useAuthResource<AuthDomain>(path, "The domain didn't load");
  // What the last change answered, until the page loads it again.
  const [latest, setLatest] = useState<AuthDomain | null>(null);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const domain = latest ?? loaded.data;

  async function call(method: "DELETE" | "POST" | "PUT", body?: unknown) {
    setBusy(true);
    setProblem(null);
    try {
      const next = await authRequest<AuthDomain>(
        path,
        "The domain wasn't changed",
        { body, method },
      );
      if (method === "DELETE") {
        setLatest(null);
        loaded.reload();
        toast.success("Sign-in is back at its first address");
      } else {
        setLatest(next);
        if (method === "POST" && next.active && !domain?.active) {
          toast.success(`${next.domain} is live`);
        }
      }
      setDraft("");
      setRemoving(false);
      router.refresh();
    } catch (error) {
      const message = readableError(error, "The domain wasn't changed");
      if (method === "PUT") setProblem(message);
      else toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  const waiting =
    domain?.domain && !domain.active
      ? domain.records.every((record) => record.done)
        ? "The records are right. The certificate takes a few minutes; check again shortly."
        : `Add these ${domain.dnsHost ? `at ${domain.dnsHost}` : "where your DNS is hosted"}, then check. DNS can take a few minutes.`
      : null;

  return (
    <SettingsCard id="domain">
      <SettingsCardBody
        aside={
          domain?.domain ? (
            <SettingsBadge>{domain.active ? "Live" : "Pending"}</SettingsBadge>
          ) : null
        }
        description="Move your hosted page and your issuer to an address of yours, such as accounts.example.com. The first address keeps working."
        icon={LiveGlobe}
        title="Your own domain"
      >
        {loaded.error && !domain ? (
          <p className="text-[13px] text-rose-700 dark:text-rose-300">
            {loaded.error}
          </p>
        ) : !domain ? (
          <span className="skeleton block h-10 w-full rounded-tile" />
        ) : domain.domain ? (
          <div className="grid min-w-0 gap-3">
            <p className="truncate font-geist-mono text-[13px]">
              {domain.domain}
            </p>
            {waiting ? (
              <p className="text-[12.5px] text-muted-foreground">{waiting}</p>
            ) : null}
            {domain.problem ? (
              <p
                className="text-[12.5px] text-amber-700 dark:text-amber-300"
                role="alert"
              >
                {domain.problem}
              </p>
            ) : null}
            {domain.active ? (
              <p className="text-[12.5px] text-muted-foreground">
                Passkeys belong to the address they were added at, so people add
                a new one here. If you use your own Google or other provider
                app, add the callback address its settings show now.
              </p>
            ) : (
              <ul className="divide-y divide-hairline rounded-tile border border-hairline">
                {domain.records.map((record) => (
                  <li
                    className="grid min-w-0 gap-1.5 px-3.5 py-3"
                    key={`${record.type} ${record.host} ${record.value}`}
                  >
                    <p className="flex items-center justify-between gap-3 text-[12px] text-muted-foreground">
                      <span>{record.type}</span>
                      <span
                        className={
                          record.done
                            ? "text-emerald-700 dark:text-emerald-300"
                            : undefined
                        }
                      >
                        {record.done ? "Found" : "Not found yet"}
                      </span>
                    </p>
                    <RecordPart label="Name" value={record.host} />
                    <RecordPart label="Value" value={record.value} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim() && !busy) {
                void call("PUT", { domain: draft.trim() });
              }
            }}
          >
            <div className="flex gap-2">
              <Input
                aria-describedby={problem ? "domain-problem" : undefined}
                aria-invalid={Boolean(problem)}
                aria-label="Your domain"
                autoComplete="off"
                className={`${DASH_FIELD} font-geist-mono`}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setProblem(null);
                }}
                placeholder="accounts.example.com"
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
                id="domain-problem"
                role="alert"
              >
                {problem}
              </p>
            ) : null}
          </form>
        )}
      </SettingsCardBody>
      {domain?.domain ? (
        <SettingsCardFooter
          action={
            <div className="flex gap-2">
              <Button
                disabled={busy}
                onClick={() => setRemoving(true)}
                size="sm"
                variant="quiet"
              >
                Remove
              </Button>
              {domain.active ? null : (
                <Button
                  data-icon-trigger
                  disabled={busy}
                  onClick={() => void call("POST")}
                  size="sm"
                  variant="raised"
                >
                  <LiveRefresh
                    className={busy ? "animate-spin" : undefined}
                    strokeWidth={1.75}
                  />
                  {busy ? "Checking…" : "Check records"}
                </Button>
              )}
            </div>
          }
          helperText={
            domain.active
              ? "Set MULTIVRS_AUTH_ISSUER to the issuer above when you're ready to use it in your app."
              : "Nothing changes for your users until this is live."
          }
        />
      ) : null}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Remove domain"
        description={
          domain?.active
            ? "Sign-in there stops at once. Apps that use it as their issuer need the first address back."
            : "You can add it again at any time."
        }
        onConfirm={() => void call("DELETE")}
        onOpenChange={setRemoving}
        open={removing}
        title={`Remove ${domain?.domain ?? "the domain"}?`}
      />
    </SettingsCard>
  );
}

function RecordPart({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-10 shrink-0 text-[12px] text-muted-foreground">
        {label}
      </span>
      <code className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
        {value}
      </code>
      <CopyButton className="shrink-0" text={value} />
    </div>
  );
}
