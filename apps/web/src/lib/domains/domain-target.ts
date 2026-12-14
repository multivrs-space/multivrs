/**
 * Where a customer's own domain points so Multivrs serves it: a hostname on
 * the deployment domain (cname.multivrs.app). MULTIVRS_DOMAIN_TARGET
 * overrides it; null when no deployment domain is configured.
 */
export function customDomainTarget(): string | null {
  const explicit = process.env.MULTIVRS_DOMAIN_TARGET?.trim().toLowerCase();
  if (explicit) return explicit.replace(/\.$/, "");
  const base = process.env.MULTIVRS_DEPLOYMENT_DOMAIN?.trim().toLowerCase();
  return base ? `cname.${base.replace(/\.$/, "")}` : null;
}

export type RoutingRecordType = "CNAME" | "ALIAS";

/** A record the domain's certificate depends on, and whether DNS has it. */
export interface CertificateRecord {
  type: "TXT" | "CAA";
  name: string;
  value: string;
  done: boolean;
}

/** Everything the domain's certificate depends on, checked live. */
export interface CertificateValidation {
  issued: boolean;
  /** CAA permission first, then any TXT records the edge waits on. */
  records: CertificateRecord[];
  /** Why issuance is stuck, beyond a missing record. */
  errors: string[];
  /** The DNS zone the records go in, when it resolves. */
  zone: string | null;
}

/** The records that point a customer's own domain at Multivrs, and whether they're live. */
export interface DomainPointing {
  /** Where the domain points, e.g. cname.multivrs.app. */
  target: string;
  /** The DNS zone the records go in, when it resolves. */
  zone: string | null;
  /** The customer's DNS host, when its nameservers are recognised. */
  dnsHost: { id: string; name: string; url: string | null } | null;
  /** The domain is the root of its zone (example.com). */
  root: boolean;
  /** Host field for the `_multivrs` ownership TXT record. */
  ownershipHost: string;
  routing: {
    type: RoutingRecordType;
    /** Host field for the routing record ("@" at the root). */
    host: string;
    value: string;
    /** The domain already resolves to the target. */
    pointed: boolean;
  };
}

/**
 * The record that points `hostname` at the target. A subdomain takes a CNAME.
 * The root of a zone can't hold a plain CNAME, so it takes an ALIAS/ANAME,
 * unless its DNS host flattens a root CNAME (Cloudflare does on every plan).
 */
export function routingRecordType(
  hostname: string,
  zone: string | null,
  dnsHostId: string | null,
): RoutingRecordType {
  if (!isZoneRoot(hostname, zone)) return "CNAME";
  return dnsHostId === "cloudflare" ? "CNAME" : "ALIAS";
}

/** Whether `hostname` is the root of its DNS zone (example.com, not www.example.com). */
export function isZoneRoot(hostname: string, zone: string | null): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (zone) return name === zone.toLowerCase().replace(/\.$/, "");
  // Zone unknown (not resolving yet): two labels is a root domain.
  return name.split(".").length === 2;
}

/** Same name, ignoring case and a trailing dot. */
export function sameDnsName(a: string, b: string): boolean {
  return (
    a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "")
  );
}
