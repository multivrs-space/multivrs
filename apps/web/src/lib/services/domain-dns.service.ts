import "server-only";
import { MultivrsError } from "@multivrs/error-utils";
import type { z } from "zod";
import type {
  dnsRecordInputSchema,
  updateDnsRecordSchema,
} from "@/lib/domains/dns.schemas";
import type { DomainDnsOverview } from "@/lib/domains/dns.types";
import { OpenproviderApiError } from "@/lib/domains/openprovider-client";
import {
  addProviderRecord,
  createProviderZone,
  getProviderDns,
  removeProviderRecord,
  updateProviderRecord,
} from "@/lib/domains/openprovider-dns";
import { getDomainDetail } from "@/lib/services/domain-management.service";

type RecordInput = z.infer<typeof dnsRecordInputSchema>;
type UpdateInput = z.infer<typeof updateDnsRecordSchema>;

export async function getDomainDns(
  userId: string,
  domainId: string,
): Promise<DomainDnsOverview> {
  const domain = await getDomainDetail(userId, domainId);
  return withDnsErrors(() => getProviderDns(domain.hostname));
}

/**
 * Creates the zone and its ownership record. Safe to repeat: a zone or record
 * that's already there is left alone, so a half-finished enable can be retried.
 */
export async function enableDomainDns(
  userId: string,
  domainId: string,
): Promise<DomainDnsOverview> {
  const domain = await getDomainDetail(userId, domainId, "manage");
  return withDnsErrors(async () => {
    let overview = await getProviderDns(domain.hostname);
    if (!overview.managed) {
      await createProviderZone(domain.hostname);
      overview = await getProviderDns(domain.hostname);
    }
    const hasOwnership = overview.records.some(
      (record) =>
        record.type === "TXT" &&
        record.name === "_multivrs" &&
        record.value.includes(domain.verificationValue),
    );
    if (hasOwnership) return overview;
    await addProviderRecord(domain.hostname, {
      name: "_multivrs",
      type: "TXT",
      value: domain.verificationValue,
      ttl: 900,
      priority: null,
    });
    return getProviderDns(domain.hostname);
  });
}

export async function addDomainDnsRecord(
  userId: string,
  domainId: string,
  input: RecordInput,
): Promise<DomainDnsOverview> {
  const domain = await getDomainDetail(userId, domainId, "manage");
  return withDnsErrors(async () => {
    await addProviderRecord(domain.hostname, input);
    return getProviderDns(domain.hostname);
  });
}

export async function updateDomainDnsRecord(
  userId: string,
  domainId: string,
  input: UpdateInput,
): Promise<DomainDnsOverview> {
  const domain = await getDomainDetail(userId, domainId, "manage");
  return withDnsErrors(async () => {
    await updateProviderRecord(domain.hostname, input.original, input.record);
    return getProviderDns(domain.hostname);
  });
}

export async function removeDomainDnsRecord(
  userId: string,
  domainId: string,
  input: RecordInput,
): Promise<DomainDnsOverview> {
  const domain = await getDomainDetail(userId, domainId, "manage");
  return withDnsErrors(async () => {
    await removeProviderRecord(domain.hostname, input);
    return getProviderDns(domain.hostname);
  });
}

/**
 * Provider errors become platform errors with the provider's name taken out,
 * so the dashboard shows what went wrong instead of a bare 500.
 */
async function withDnsErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof OpenproviderApiError)) throw error;
    const reason = error.message
      .replace(/^Openprovider:\s*/, "")
      .replace(/\s*\(code \d+\)$/, "");
    const clientError = error.status >= 400 && error.status < 500;
    throw new MultivrsError(
      clientError ? "validation_error" : "internal_error",
      `DNS change failed: ${reason}`,
      clientError ? 422 : 502,
    );
  }
}
