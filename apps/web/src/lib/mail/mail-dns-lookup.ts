import "server-only";

import { Resolver } from "node:dns/promises";
import { type DnsHost, dnsHostFromNameservers } from "@/lib/mail/dns-host";

export interface DnsZone {
  zone: string;
  nameservers: string[];
  host: DnsHost | null;
}

/** "absent": the record definitely isn't there. "error": no one could say. */
export type DnsAnswer<T> = { value: T } | "absent" | "error";

const PUBLIC_DNS = ["1.1.1.1", "8.8.8.8"];
/** Answers that mean the name or record doesn't exist, not that DNS failed. */
const ABSENT_CODES = new Set(["ENOTFOUND", "ENODATA"]);

function publicResolver() {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  resolver.setServers(PUBLIC_DNS);
  return resolver;
}

/**
 * The zone a domain's records live in and the provider serving it: the
 * nearest name, walking up from the domain, that has its own nameservers.
 */
export async function findDnsZone(domain: string): Promise<DnsZone | null> {
  const resolver = publicResolver();
  const labels = domain.toLowerCase().replace(/\.$/, "").split(".");
  // Stop above the TLD: a bare "com" is never the customer's zone.
  for (let start = 0; start < labels.length - 1; start++) {
    const zone = labels.slice(start).join(".");
    try {
      const nameservers = await resolver.resolveNs(zone);
      if (nameservers.length) {
        return { zone, nameservers, host: dnsHostFromNameservers(nameservers) };
      }
    } catch {
      // No delegation at this name (or DNS is slow): try the parent.
    }
  }
  return null;
}

/**
 * Resolvers to ask, best first. The zone's own nameservers come first: they
 * have an edit the moment it's saved, where a public resolver can keep an
 * old "not found" for up to an hour. A public resolver backs them up.
 */
export async function zoneResolvers(zone: DnsZone | null): Promise<Resolver[]> {
  const resolvers: Resolver[] = [];
  if (zone) {
    const lookup = publicResolver();
    const addresses = await Promise.all(
      zone.nameservers
        .slice(0, 3)
        .map((server) => lookup.resolve4(server).catch(() => [])),
    );
    const servers = addresses.flat();
    if (servers.length) {
      const authoritative = new Resolver({ timeout: 2500, tries: 2 });
      authoritative.setServers(servers);
      resolvers.push(authoritative);
    }
  }
  resolvers.push(publicResolver());
  return resolvers;
}

/**
 * Asks each resolver in turn. The first answer wins and a definite "no such
 * record" ends the search; a timeout or refusal moves on to the next one.
 */
export async function askDns<T>(
  resolvers: readonly Resolver[],
  query: (resolver: Resolver) => Promise<T>,
): Promise<DnsAnswer<T>> {
  for (const resolver of resolvers) {
    try {
      return { value: await query(resolver) };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code && ABSENT_CODES.has(code)) return "absent";
    }
  }
  return "error";
}
