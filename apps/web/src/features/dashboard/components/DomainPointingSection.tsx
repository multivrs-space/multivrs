"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { CopyButton } from "@/components/CopyButton";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveLink, LiveRefresh } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { toastConnections } from "@/features/dashboard/components/toast-connections";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { ProjectConnections } from "@/features/dashboard/types/project-connections.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainDetail } from "@/lib/domains/dns.types";
import type {
  CertificateValidation,
  DomainPointing,
} from "@/lib/domains/domain-target";

const GRID = "grid-cols-[64px_minmax(140px,0.7fr)_minmax(260px,1.5fr)_130px]";

const verifyResponseSchema = z.object({ verified: z.boolean() });
const errorResponseSchema = z.object({
  error: z.object({ message: z.string() }),
});

function Value({ value, full }: { value: string; full?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0">
        <span
          className="block truncate font-geist-mono text-[12px] text-foreground/80"
          title={full ?? value}
        >
          {value}
        </span>
        {full && full !== value ? (
          <span
            className="block truncate font-geist-mono text-[10.5px] text-muted-foreground"
            title={full}
          >
            {full}
          </span>
        ) : null}
      </span>
      <CopyButton className="size-7 shrink-0" text={value} />
    </span>
  );
}

/** Yes to signing in on a domain, from the message about it. */
async function allowSignIn(domainId: string, projectId: string) {
  try {
    const { connections } = await apiRequest<{
      connections: ProjectConnections | null;
    }>(`/api/domains/${domainId}`, "Sign-in wasn't allowed", {
      body: { connect: true, projectId },
      method: "PATCH",
    });
    toastConnections("Done", connections);
  } catch (error) {
    toast.error(readableError(error, "Sign-in wasn't allowed"));
  }
}

function CheckRecordsButton({
  domainId,
  projectId,
  verified,
}: {
  domainId: string;
  projectId: string | null;
  verified: boolean;
}) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  function check() {
    setChecking(true);
    void fetch(`/api/domains/${domainId}/verify`, { method: "POST" })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const error = errorResponseSchema.safeParse(body);
          throw new Error(
            error.success ? error.data.error.message : "Unable to check DNS",
          );
        }
        const result = verifyResponseSchema.parse(body);
        if (!result.verified) {
          toast.error(
            "The ownership record isn't live yet. DNS changes can take a few minutes to show up.",
          );
        } else {
          toast.success(
            verified ? "Records checked" : "Domain ownership verified",
          );
          if (!verified && projectId) {
            toast("Let people sign in on this domain?", {
              action: {
                label: "Allow",
                onClick: () => void allowSignIn(domainId, projectId),
              },
              cancel: { label: "No", onClick: () => undefined },
              description:
                "It's added to the project's Auth app, if there is one.",
              duration: 60_000,
            });
          }
        }
        router.refresh();
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error ? error.message : "Unable to check DNS",
        );
      })
      .then(() => setChecking(false));
  }

  return (
    <Button
      data-icon-trigger
      disabled={checking}
      onClick={check}
      size="sm"
      variant="raised"
    >
      <LiveRefresh
        className={checking ? "animate-spin" : undefined}
        strokeWidth={1.75}
      />
      {checking ? "Checking…" : "Check records"}
    </Button>
  );
}

/** `_acme-challenge.example.com` in zone example.com is `_acme-challenge`. */
function relativeHost(name: string, zone: string | null): string {
  const bare = name.replace(/\.$/, "");
  if (!zone) return bare;
  if (bare === zone) return "@";
  return bare.endsWith(`.${zone}`) ? bare.slice(0, -(zone.length + 1)) : bare;
}

/** The records that point a domain the customer owns at Multivrs. */
export function DomainPointingSection({
  domain,
  pointing,
  certificate,
  multivrsDns,
}: {
  domain: DomainDetail;
  pointing: DomainPointing;
  /** What a pending certificate waits on; null when nothing is pending. */
  certificate: CertificateValidation | null;
  /** The domain's DNS is hosted by Multivrs (records are added below). */
  multivrsDns: boolean;
}) {
  const { dnsHost, routing, root, zone } = pointing;
  const rootUnsupported = root && !multivrsDns && routing.type === "ALIAS";
  const where = multivrsDns
    ? "in DNS records below"
    : dnsHost
      ? `at ${dnsHost.name}`
      : "where your DNS is hosted";
  const rows = [
    {
      type: "TXT",
      host: pointing.ownershipHost,
      full: domain.verificationName,
      value: domain.verificationValue,
      done: domain.verified,
      doneLabel: "Verified",
      waitingLabel: "Not found",
    },
    // A root on a host without root CNAMEs can't point here at all (an
    // ALIAS reaches the edge as bare addresses, which it won't activate).
    ...(rootUnsupported
      ? []
      : [
          {
            type: routing.type,
            host: routing.host,
            full: domain.hostname,
            value: routing.value,
            done: routing.pointed,
            doneLabel: "Pointing here",
            waitingLabel: "Not detected",
          },
        ]),
    // Multivrs DNS adds the certificate's records itself; other hosts need them.
    ...(multivrsDns || rootUnsupported
      ? []
      : (certificate?.records ?? []).map((record) => ({
          type: record.type,
          host: relativeHost(record.name, zone),
          full: record.name,
          value: record.value,
          done: record.done,
          doneLabel: record.type === "CAA" ? "Allows HTTPS" : "Found",
          waitingLabel: "Needed for HTTPS",
        }))),
  ];
  // A host that flattens root CNAMEs proxies them too; ours must stay DNS only.
  const flattensRoot = dnsHost?.id === "cloudflare";

  return (
    <DashCard aria-label="Point your domain">
      <DashCardHeader
        action={
          <CheckRecordsButton
            projectId={domain.projectId}
            domainId={domain.id}
            verified={domain.verified}
          />
        }
        description={`Add these records ${where}, then check them.`}
        icon={LiveLink}
        title="Point your domain"
      />
      <div className="mt-4 overflow-x-auto">
        <div className="min-w-[720px] px-2 pb-2">
          <div
            className={`grid ${GRID} gap-4 px-3 py-2 font-geist-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground`}
          >
            <span>Type</span>
            <span>{zone ? "Host" : "Name"}</span>
            <span>Value</span>
            <span>Status</span>
          </div>
          <div className="divide-y divide-hairline">
            {rows.map((row) => (
              <div
                className={`grid ${GRID} items-center gap-4 rounded-tile px-3 py-3 transition-colors hover:bg-foreground/[0.025]`}
                key={row.type + row.host + row.value}
              >
                <span className="surface-inset w-fit rounded-md px-2 py-0.5 font-geist-mono text-[11px] font-semibold text-foreground/80">
                  {row.type}
                </span>
                <Value full={zone ? row.full : undefined} value={row.host} />
                <Value value={row.value} />
                <StatusOrb
                  className="w-fit"
                  label={row.done ? row.doneLabel : row.waitingLabel}
                  pill
                  tone={row.done ? "ready" : "queued"}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-2 px-5 pb-5 text-[12.5px] leading-relaxed text-muted-foreground">
        {root && multivrsDns ? (
          <p>
            Multivrs DNS can't point a root domain yet. Connect{" "}
            <span className="font-geist-mono text-[12px]">
              www.{domain.hostname}
            </span>{" "}
            instead and send the root there.
          </p>
        ) : rootUnsupported ? (
          <p>
            {dnsHost ? dnsHost.name : "Your DNS host"} can't point a root domain
            here: it needs a CNAME, and a root domain can't have one. Connect{" "}
            <span className="font-geist-mono text-[12px]">
              www.{domain.hostname}
            </span>{" "}
            instead, then redirect {domain.hostname} to it at{" "}
            {dnsHost ? dnsHost.name : "your DNS host"}.
          </p>
        ) : null}
        {flattensRoot && dnsHost ? (
          <p>
            {root ? `${dnsHost.name} flattens a CNAME at the root. ` : ""}Keep
            the CNAME DNS only, not proxied.
          </p>
        ) : null}
        {certificate && !multivrsDns
          ? certificate.errors.map((error) => (
              <p className="text-destructive" key={error}>
                {error}
              </p>
            ))
          : null}
        {!domain.projectId ? (
          <p>Connect a project above so this domain has something to serve.</p>
        ) : domain.verified ? null : (
          <p>
            Once ownership is verified, Multivrs issues the TLS certificate and
            its status shows below.
          </p>
        )}
        {dnsHost?.url && !multivrsDns ? (
          <a
            className="inline-flex text-foreground/80 underline decoration-hairline underline-offset-4 hover:text-foreground"
            href={dnsHost.url}
            rel="noreferrer"
            target="_blank"
          >
            Open {dnsHost.name} DNS
          </a>
        ) : null}
      </div>
    </DashCard>
  );
}
