import "server-only";
import { ConfigurationError, ValidationError } from "@multivrs/error-utils";
import type { AuthDomain } from "@/features/dashboard/types/auth-app.types";
import { authAdmin } from "@/lib/auth-apps/admin-client";
import { DNS_RECORD_TYPES } from "@/lib/domains/dns.types";
import { sameDnsName } from "@/lib/domains/domain-target";
import { askDns, findDnsZone, zoneResolvers } from "@/lib/mail/mail-dns-lookup";
import { prisma } from "@/lib/prisma";
import { requireAuthApp } from "./auth-app.service";
import { projectUsesDomain, releaseAuthDomain } from "./auth-domain-edge";
import {
  type EdgeHostnameState,
  provisionEdgeHostname,
  readEdgeHostname,
} from "./cloudflare-hostname.service";
import { addDomainDnsRecord, getDomainDns } from "./domain-dns.service";
import { getDomainPointing } from "./domain-pointing.service";
import { logWarning } from "./logger.service";

const NONE: AuthDomain = {
  active: false,
  dnsHost: null,
  domain: null,
  problem: null,
  records: [],
};

/** Shows the domain belongs to whoever runs this app. */
const proofFor = (appId: string) => `multivrs-auth=${appId}`;

async function describe(
  appId: string,
  domain: string,
  active: boolean,
  edge: EdgeHostnameState | null,
): Promise<AuthDomain & { owned: boolean; pointed: boolean }> {
  const [pointing, zone] = await Promise.all([
    getDomainPointing(domain),
    findDnsZone(domain).catch(() => null),
  ]);
  if (!pointing) {
    throw new ConfigurationError("Custom domains aren't available here yet");
  }
  const resolvers = await zoneResolvers(zone);
  const proof = proofFor(appId);
  const found = await askDns(resolvers, (resolver) =>
    resolver.resolveTxt(`_multivrs.${domain}`),
  );
  const owned =
    typeof found === "object" &&
    found.value.some((parts) => parts.join("") === proof);
  const { routing } = pointing;
  const relative = (name: string) =>
    pointing.zone && name.endsWith(`.${pointing.zone}`)
      ? name.slice(0, -(pointing.zone.length + 1))
      : name;
  return {
    active,
    dnsHost: pointing.dnsHost?.name ?? null,
    domain,
    owned,
    pointed: routing.pointed,
    problem: edge?.errors[0] ?? null,
    records: [
      {
        done: owned,
        host: pointing.ownershipHost,
        type: "TXT",
        value: proof,
      },
      {
        done: routing.pointed,
        host: routing.host,
        type: routing.type,
        value: routing.value,
      },
      ...(active ? [] : (edge?.records ?? []))
        // Ours above already covers the name itself.
        .filter((record) => !sameDnsName(record.name, `_multivrs.${domain}`))
        .map((record) => ({
          done: false,
          host: relative(record.name),
          type: record.type,
          value: record.value,
        })),
    ],
  };
}

const shown = ({
  owned: _owned,
  pointed: _pointed,
  ...domain
}: Awaited<ReturnType<typeof describe>>): AuthDomain => domain;

/**
 * Add the records a domain still needs, when we run its DNS. A name that
 * already has a record is left for its owner to sort out. Never throws: the
 * records are on the page to add by hand.
 */
async function addOwnRecords(
  userId: string,
  owner: string,
  { domain, records }: AuthDomain,
): Promise<void> {
  if (!domain) return;
  try {
    const managed = await prisma.domain.findMany({
      where: { managed: true, userId: owner },
      select: { hostname: true, id: true },
    });
    const zone = managed.find(({ hostname }) =>
      domain.endsWith(`.${hostname}`),
    );
    if (!zone) return;
    const overview = await getDomainDns(userId, zone.id);
    if (!overview.managed) return;
    const used = new Set(overview.records.map(({ name }) => name));
    for (const record of records) {
      const type = DNS_RECORD_TYPES.find((one) => one === record.type);
      if (record.done || !type || used.has(record.host)) continue;
      await addDomainDnsRecord(userId, zone.id, {
        name: record.host,
        priority: null,
        ttl: 900,
        type,
        value: record.value,
      });
    }
  } catch (error) {
    logWarning("auth_domains.records_not_added", error);
  }
}

export async function getAuthDomain(
  userId: string,
  appId: string,
): Promise<AuthDomain> {
  const app = await requireAuthApp(userId, appId, "update");
  if (!app.domain) return NONE;
  const edge = app.domain_active
    ? null
    : await readEdgeHostname(app.domain).catch(() => null);
  return shown(await describe(appId, app.domain, app.domain_active, edge));
}

async function store(
  userId: string,
  appId: string,
  domain: string | null,
  active: boolean,
) {
  await authAdmin<unknown>(`/apps/${appId}/domain`, {
    actor: userId,
    body: { active, domain },
    method: "PUT",
  });
}

/** Remember the domain and say which records it needs. Nothing moves yet. */
export async function setAuthDomain(
  userId: string,
  appId: string,
  domain: string,
): Promise<AuthDomain> {
  const app = await requireAuthApp(userId, appId, "update");
  if (app.domain_active) {
    throw new ValidationError("Remove the domain in use first");
  }
  if (await projectUsesDomain(domain)) {
    throw new ValidationError(
      "A project already uses that domain. Pick another, such as login.example.com.",
    );
  }
  await store(userId, appId, domain, false);
  const wanted = shown(await describe(appId, domain, false, null));
  await addOwnRecords(userId, app.owner_account, wanted);
  return wanted;
}

/** Look at the records, and turn the domain on once all of it works. */
export async function checkAuthDomain(
  userId: string,
  appId: string,
): Promise<AuthDomain> {
  const app = await requireAuthApp(userId, appId, "update");
  if (!app.domain) throw new ValidationError("Add a domain first");
  const { domain } = app;
  const before = await describe(appId, domain, app.domain_active, null);
  // Nothing is asked for in the name of a domain that isn't theirs.
  if (app.domain_active || !before.owned || !before.pointed) {
    return shown(before);
  }
  if (await projectUsesDomain(domain)) {
    throw new ValidationError("A project already uses that domain");
  }
  const edge = await provisionEdgeHostname(domain);
  if (!edge.configured) {
    throw new ConfigurationError("Custom domains aren't available here yet");
  }
  const active = edge.status === "active";
  if (active) await store(userId, appId, domain, true);
  const now = shown(await describe(appId, domain, active, edge));
  if (!active) await addOwnRecords(userId, app.owner_account, now);
  return now;
}

/** Back to the address the app started with. */
export async function removeAuthDomain(
  userId: string,
  appId: string,
): Promise<void> {
  const app = await requireAuthApp(userId, appId, "update");
  await store(userId, appId, null, false);
  // Only one that worked was theirs for certain.
  if (app.domain && app.domain_active) await releaseAuthDomain(app.domain);
}
