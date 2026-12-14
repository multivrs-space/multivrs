import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DNS_RECORD_TYPES,
  type DnsRecord,
  type DnsRecordType,
} from "@/lib/domains/dns.types";

/**
 * A record as the provider returns it. Zones also hold records the provider
 * manages itself (SOA, the apex NS set), so the type stays open here and
 * `toDnsRecords` keeps only the ones a customer can edit.
 */
export const providerRecordSchema = z.object({
  name: z.string().optional().default(""),
  type: z.string(),
  value: z.string(),
  ttl: z.coerce.number(),
  prio: z.coerce.number().optional(),
});

export interface DnsRecordInput {
  name: string;
  type: DnsRecord["type"];
  value: string;
  ttl: number;
  priority?: number | null;
}

export function toProviderRecord(record: DnsRecordInput): object {
  return {
    name: record.name === "@" ? "" : record.name,
    type: record.type,
    value: record.value,
    ttl: record.ttl,
    ...(record.priority === null || record.priority === undefined
      ? {}
      : { prio: record.priority }),
  };
}

type ProviderRecord = z.infer<typeof providerRecordSchema>;

/** The zone's customer-editable records: no SOA, no apex NS set. */
export function toDnsRecords(
  hostname: string,
  records: ProviderRecord[],
): DnsRecord[] {
  return records.flatMap((record) => {
    const type = editableType(record.type);
    const name = relativeName(hostname, record.name);
    if (!type || (type === "NS" && name === "@")) return [];
    return [toDnsRecord(name, type, record)];
  });
}

function editableType(type: string): DnsRecordType | null {
  const upper = type.toUpperCase();
  return DNS_RECORD_TYPES.find((known) => known === upper) ?? null;
}

function relativeName(hostname: string, name: string): string {
  const suffix = `.${hostname}`;
  if (!name || name === hostname) return "@";
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

function toDnsRecord(
  name: string,
  type: DnsRecordType,
  record: ProviderRecord,
): DnsRecord {
  const identity = JSON.stringify([name, type, record.value, record.prio]);
  return {
    id: createHash("sha256").update(identity).digest("hex").slice(0, 16),
    name,
    type,
    value: record.value,
    ttl: record.ttl,
    priority: record.prio ?? null,
  };
}
