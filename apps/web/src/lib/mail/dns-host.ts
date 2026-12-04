/**
 * Where a domain's DNS lives, read from its nameservers, and how its Host
 * field wants names written. Most providers take the Host relative to the
 * zone and add the zone themselves, so a pasted full name ends up as
 * `name.zone.zone`.
 */

export interface DnsHost {
  id: string;
  name: string;
  /** The page where the records are edited, when it can be linked directly. */
  dnsUrl?: (zone: string) => string;
  /** One provider-specific step worth saying, if any. */
  note?: string;
  /** Strips the zone from a pasted full name instead of adding it again. */
  acceptsFullName?: boolean;
}

const HOSTS: readonly (DnsHost & { nameservers: RegExp })[] = [
  {
    id: "namecheap",
    name: "Namecheap",
    nameservers: /\.registrar-servers\.com$/,
    dnsUrl: (zone) =>
      `https://ap.www.namecheap.com/domains/domaincontrolpanel/${zone}/advancedns`,
    note: "Add the MX records under Mail Settings after choosing Custom MX; the others go under Host Records.",
  },
  {
    id: "godaddy",
    name: "GoDaddy",
    nameservers: /\.domaincontrol\.com$/,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    nameservers: /\.ns\.cloudflare\.com$/,
    dnsUrl: () => "https://dash.cloudflare.com",
    note: "Set CNAME records to DNS only, not proxied.",
    acceptsFullName: true,
  },
  {
    id: "vercel",
    name: "Vercel",
    nameservers: /\.vercel-dns\.com$/,
    dnsUrl: () => "https://vercel.com/dashboard/domains",
    acceptsFullName: true,
  },
  { id: "porkbun", name: "Porkbun", nameservers: /\.porkbun\.com$/ },
  {
    id: "route53",
    name: "Amazon Route 53",
    nameservers: /\.awsdns-\d+\.(com|net|org|co\.uk)$/,
  },
  {
    id: "squarespace",
    name: "Squarespace",
    nameservers: /\.googledomains\.com$/,
  },
  { id: "hostinger", name: "Hostinger", nameservers: /\.dns-parking\.com$/ },
  { id: "namecom", name: "Name.com", nameservers: /\.name\.com$/ },
  { id: "namesilo", name: "NameSilo", nameservers: /\.dnsowl\.com$/ },
  {
    id: "digitalocean",
    name: "DigitalOcean",
    nameservers: /\.digitalocean\.com$/,
  },
];

/** The provider behind a set of nameservers, or null when it isn't known. */
export function dnsHostFromNameservers(
  nameservers: readonly string[],
): DnsHost | null {
  for (const server of nameservers) {
    const name = server.toLowerCase().replace(/\.$/, "");
    const match = HOSTS.find(({ nameservers }) => nameservers.test(name));
    if (match) {
      const { nameservers: _, ...host } = match;
      return host;
    }
  }
  return null;
}

/**
 * The value for a provider's Host field: the name relative to the zone,
 * `@` for the zone itself. A name outside the zone stays whole.
 */
export function hostFieldValue(zone: string, name: string): string {
  const full = name.toLowerCase().replace(/\.$/, "");
  if (full === zone) return "@";
  const suffix = `.${zone}`;
  return full.endsWith(suffix) ? full.slice(0, -suffix.length) : full;
}

/** Where a record lands when its full name is pasted into a relative Host field. */
export function doubledDnsName(zone: string, name: string): string {
  return `${name.toLowerCase().replace(/\.$/, "")}.${zone}`;
}
