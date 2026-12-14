import "server-only";
import type { DomainDetail } from "@/lib/domains/dns.types";
import type {
  CertificateRecord,
  CertificateValidation,
} from "@/lib/domains/domain-target";
import { askDns, findDnsZone, zoneResolvers } from "@/lib/mail/mail-dns-lookup";
import {
  type EdgeHostnameState,
  readEdgeHostname,
} from "@/lib/services/cloudflare-hostname.service";

/**
 * The authority the edge issues custom-hostname certificates from on our
 * plan (choosing another is Enterprise-only). An edge error that names a
 * different one wins.
 */
const EDGE_CERTIFICATE_AUTHORITY = "ssl.com";

/**
 * Every record the domain's certificate depends on, each with whether it's
 * already in DNS, so the page can list them all at once: a CAA record when
 * the domain's CAA leaves the edge's authority out (known from DNS before the
 * edge ever tries), then any TXT records the edge still waits on.
 */
export async function certificateValidation(
  domain: DomainDetail,
): Promise<CertificateValidation | null> {
  if (!domain.projectId) return null;
  const issued = domain.certStatus === "active";
  const [zone, edge] = await Promise.all([
    findDnsZone(domain.hostname).catch(() => null),
    domain.verified && !issued
      ? readEdgeHostname(domain.hostname).catch(() => null)
      : Promise.resolve(null),
  ]);
  const resolvers = await zoneResolvers(zone);
  const caa = await caaRecord(
    domain.hostname,
    authorityFrom(edge) ?? EDGE_CERTIFICATE_AUTHORITY,
  );
  const txt = await Promise.all(
    (edge?.records ?? [])
      .filter((record) => record.type === "TXT")
      .map(async (record) => ({
        ...record,
        type: "TXT" as const,
        done: await hasTxt(resolvers, record.name, record.value),
      })),
  );
  return {
    issued,
    records: [...(caa ? [caa] : []), ...txt],
    errors: edge?.errors ?? [],
    zone: zone?.zone ?? null,
  };
}

function authorityFrom(edge: EdgeHostnameState | null): string | undefined {
  const caa = edge?.records.find((record) => record.type === "CAA");
  return caa ? /"([^"]+)"/.exec(caa.value)?.[1] : undefined;
}

/**
 * CAA applies from the closest name, walking up from the hostname, that has
 * CAA records. None anywhere means any authority may issue: no row.
 */
async function caaRecord(
  hostname: string,
  authority: string,
): Promise<CertificateRecord | null> {
  const labels = hostname.toLowerCase().replace(/\.$/, "").split(".");
  const resolvers = await zoneResolvers(null);
  for (let start = 0; start < labels.length - 1; start++) {
    const name = labels.slice(start).join(".");
    const answer = await askDns(resolvers, (resolver) =>
      resolver.resolveCaa(name),
    );
    if (typeof answer !== "object" || answer.value.length === 0) continue;
    const allowed = answer.value.some(
      (record) => record.issue?.split(";")[0]?.trim() === authority,
    );
    return {
      type: "CAA",
      name,
      value: `0 issue "${authority}"`,
      done: allowed,
    };
  }
  return null;
}

async function hasTxt(
  resolvers: Awaited<ReturnType<typeof zoneResolvers>>,
  name: string,
  value: string,
): Promise<boolean> {
  const answer = await askDns(resolvers, (resolver) =>
    resolver.resolveTxt(name),
  );
  return (
    typeof answer === "object" &&
    answer.value.some((chunks) => chunks.join("") === value)
  );
}
