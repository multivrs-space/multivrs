import "server-only";

import {
  customDomainTarget,
  type DomainPointing,
  isZoneRoot,
  routingRecordType,
  sameDnsName,
} from "@/lib/domains/domain-target";
import { hostFieldValue } from "@/lib/mail/dns-host";
import {
  askDns,
  type DnsZone,
  findDnsZone,
  zoneResolvers,
} from "@/lib/mail/mail-dns-lookup";

export async function getDomainPointing(
  hostname: string,
): Promise<DomainPointing | null> {
  const target = customDomainTarget();
  if (!target) return null;
  const found = await findDnsZone(hostname).catch(() => null);
  const zone = found?.zone ?? null;
  const relative = (name: string) => (zone ? hostFieldValue(zone, name) : name);
  return {
    target,
    zone,
    dnsHost:
      found?.host != null
        ? {
            id: found.host.id,
            name: found.host.name,
            url: found.host.dnsUrl?.(found.zone) ?? null,
          }
        : null,
    root: isZoneRoot(hostname, zone),
    ownershipHost: relative(`_multivrs.${hostname}`),
    routing: {
      type: routingRecordType(hostname, zone, found?.host?.id ?? null),
      host: relative(hostname),
      value: target,
      pointed: await isPointedAt(hostname, target, found).catch(() => false),
    },
  };
}

/**
 * A CNAME to the target, or (for a root ALIAS or flattened CNAME, which
 * answer with addresses) the same addresses the target resolves to.
 */
async function isPointedAt(
  hostname: string,
  target: string,
  zone: DnsZone | null,
): Promise<boolean> {
  const resolvers = await zoneResolvers(zone);
  const cname = await askDns(resolvers, (resolver) =>
    resolver.resolveCname(hostname),
  );
  if (
    typeof cname === "object" &&
    cname.value.some((name) => sameDnsName(name, target))
  ) {
    return true;
  }
  const [own, expected] = await Promise.all([
    askDns(resolvers, (resolver) => resolver.resolve4(hostname)),
    zoneResolvers(null).then((publicResolvers) =>
      askDns(publicResolvers, (resolver) => resolver.resolve4(target)),
    ),
  ]);
  if (typeof own !== "object" || typeof expected !== "object") return false;
  return own.value.some((address) => expected.value.includes(address));
}
