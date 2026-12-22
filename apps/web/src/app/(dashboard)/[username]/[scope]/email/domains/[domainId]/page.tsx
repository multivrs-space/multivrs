import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveArrowLeft, LiveShieldCheck } from "@/components/icons/animated";
import { DashboardPageHeader } from "@/features/dashboard/components/DashboardPageHeader";
import { PageBody } from "@/features/dashboard/components/PageBody";
import { ProjectChoiceCard } from "@/features/dashboard/components/ProjectChoiceCard";
import { MailDnsRecordsCard } from "@/features/mail/domain/MailDnsRecordsCard";
import { MailDomainChecks } from "@/features/mail/domain/MailDomainChecks";
import { MailDomainSetupCard } from "@/features/mail/domain/MailDomainSetupCard";
import {
  domainChecks,
  regionName,
} from "@/features/mail/domain/mail-domain-checks";
import { MailDomainDeleteButton } from "@/features/mail/MailDomainDeleteButton";
import { MailDomainVerifyButton } from "@/features/mail/MailDomainVerifyButton";
import { getServerSession } from "@/lib/auth/session";
import { findDnsZone } from "@/lib/mail/mail-dns-lookup";
import { isAuthenticatedSendingDomain } from "@/lib/mail/mail-domain-dns";
import { RECEIVING_PURPOSE } from "@/lib/mail/ses-domain-snapshot";
import { prisma } from "@/lib/prisma";
import { ownedOrTeamWhere } from "@/lib/services/account-access";
import { domainProjectOptions } from "@/lib/services/domain.service";
import { mailDomainDnsMode } from "@/lib/services/mail-domain.service";

export default async function MailDomainDnsPage({
  params,
}: {
  params: Promise<{ username: string; scope: string; domainId: string }>;
}) {
  const [{ username, scope, domainId }, session] = await Promise.all([
    params,
    getServerSession(),
  ]);
  if (!session) redirect("/login");

  // Yours, or one on an account whose team you're on.
  const domain = await prisma.mailDomain.findFirst({
    where: { id: domainId, OR: ownedOrTeamWhere(session.user.id) },
    include: { dnsRecords: { orderBy: [{ purpose: "asc" }, { name: "asc" }] } },
  });
  if (!domain) notFound();

  const [dnsMode, dnsZone, projects] = await Promise.all([
    mailDomainDnsMode(domain.userId, domain.domain),
    findDnsZone(domain.domain),
    domainProjectOptions(session.user.id, username),
  ]);
  const automatic = dnsMode === "automatic";
  const zone = dnsZone?.zone ?? null;
  const host = dnsZone?.host
    ? {
        name: dnsZone.host.name,
        dnsUrl: dnsZone.host.dnsUrl?.(dnsZone.zone) ?? null,
        note: dnsZone.host.note ?? null,
        acceptsFullName: dnsZone.host.acceptsFullName ?? false,
      }
    : null;
  const verified = isAuthenticatedSendingDomain(domain);
  const status = verified
    ? "Verified"
    : domain.status === "failed"
      ? "Failed"
      : "Pending";
  const backHref = `/${username}/${scope}/emails?view=domains`;
  const facts = [
    ["Region", regionName(domain.region)],
    [
      "DNS",
      automatic ? "Managed by Multivrs" : (host?.name ?? "Your provider"),
    ],
  ];

  return (
    <PageBody>
      <Link
        className="flex w-fit items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
        data-icon-trigger
        href={backHref}
      >
        <LiveArrowLeft className="size-3.5" strokeWidth={2} />
        Domains
      </Link>
      <DashboardPageHeader
        actions={
          <>
            <MailDomainDeleteButton
              backHref={backHref}
              domain={domain.domain}
              domainId={domain.id}
            />
            <MailDomainVerifyButton domainId={domain.id} verified={verified} />
          </>
        }
        eyebrow="Emails · Sending domain"
        title={<span className="break-all">{domain.domain}</span>}
      >
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
          <StatusOrb
            label={status}
            pill
            tone={
              verified
                ? "ready"
                : domain.status === "failed"
                  ? "error"
                  : "building"
            }
          />
          {facts.map(([label, value]) => (
            <span className="text-muted-foreground" key={label}>
              {label} <span className="text-foreground/80">{value}</span>
            </span>
          ))}
        </div>
      </DashboardPageHeader>
      <MailDomainChecks
        checks={domainChecks(domain.dnsRecords, RECEIVING_PURPOSE)}
      />
      <MailDomainSetupCard automatic={automatic} host={host} zone={zone} />
      <MailDnsRecordsCard
        automatic={automatic}
        checkedAt={domain.verificationCheckedAt?.toISOString() ?? null}
        receivingPurpose={RECEIVING_PURPOSE}
        records={domain.dnsRecords}
        zone={automatic ? null : zone}
      />
      <ProjectChoiceCard
        connects={
          verified
            ? "The project's Auth emails come from this domain, and its code gets a key to send with. If it has no sending address, no-reply is made."
            : null
        }
        description={
          verified
            ? "Its mailboxes move with it."
            : "Its mailboxes move with it. You can connect it to the project once it's verified."
        }
        path={`/api/mail/domains/${domain.id}`}
        projectId={domain.projectId}
        projects={projects}
      />
      <p
        className="flex items-start gap-2.5 px-1 text-[12.5px] leading-relaxed text-muted-foreground"
        data-icon-trigger
      >
        <LiveShieldCheck
          className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
          strokeWidth={1.75}
        />
        Checks refresh on their own. Mail from this domain stays blocked until
        it's verified, so unsigned mail never hurts its reputation.
      </p>
    </PageBody>
  );
}
