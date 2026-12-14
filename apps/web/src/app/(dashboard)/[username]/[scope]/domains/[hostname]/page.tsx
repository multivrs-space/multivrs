import { NotFoundError } from "@multivrs/error-utils";
import { notFound } from "next/navigation";
import { DomainDnsPage } from "@/features/dashboard/components/DomainDnsPage";
import { getServerSession } from "@/lib/auth/session";
import { domainProjectOptions } from "@/lib/services/domain.service";
import { certificateValidation } from "@/lib/services/domain-certificate-records.service";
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
      detail.then(certificateValidation).catch(() => null),
    ],
  );
  return { domain, overview, projects, pointing, certificate };
}
