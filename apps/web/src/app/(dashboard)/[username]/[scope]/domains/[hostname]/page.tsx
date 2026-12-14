import { NotFoundError } from "@multivrs/error-utils";
import { notFound } from "next/navigation";
import { DomainDnsPage } from "@/features/dashboard/components/DomainDnsPage";
import { getServerSession } from "@/lib/auth/session";
import type { DomainDetail } from "@/lib/domains/dns.types";
import type { CertificateValidation } from "@/lib/domains/domain-target";
import { readEdgeHostname } from "@/lib/services/cloudflare-hostname.service";
import { domainProjectOptions } from "@/lib/services/domain.service";
import { getDomainDns } from "@/lib/services/domain-dns.service";
import { getDomainDetail } from "@/lib/services/domain-management.service";
import { getDomainPointing } from "@/lib/services/domain-pointing.service";

export default async function DomainPage({
  params,
}: {
  params: Promise<{ username: string; scope: string; hostname: string }>;
}) {
  const session = await getServerSession();
  if (!session) notFound();
  const { username, scope, hostname } = await params;
  let data: Awaited<ReturnType<typeof loadDomainPage>>;
  try {
    data = await loadDomainPage(session.user.id, username, hostname);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  return (
    <DomainDnsPage
      domain={data.domain}
      initialOverview={data.overview}
      certificate={data.certificate}
      pointing={data.pointing}
      backUrl={`/${username}/${scope}/domains`}
      projects={data.projects}
    />
  );
}

async function loadDomainPage(
  userId: string,
  username: string,
  hostname: string,
) {
  const detail = getDomainDetail(userId, hostname);
  const [domain, overview, projects, pointing, certificate] = await Promise.all(
    [
      detail,
      getDomainDns(userId, hostname),
      domainProjectOptions(userId, username),
      // DNS lookups only; a slow resolver mustn't fail the page.
      detail
        .then((found) => getDomainPointing(found.hostname))
        .catch(() => null),
      detail.then(loadCertificateValidation).catch(() => null),
    ],
  );
  return { domain, overview, projects, pointing, certificate };
}

/** The records a pending certificate waits on, straight from the edge. */
async function loadCertificateValidation(
  domain: DomainDetail,
): Promise<CertificateValidation | null> {
  if (!domain.projectId || !domain.verified || domain.certStatus === "active")
    return null;
  const state = await readEdgeHostname(domain.hostname);
  return state ? { records: state.records, errors: state.errors } : null;
}
