import "server-only";
import { MultivrsError } from "@multivrs/error-utils";
import { z } from "zod";

/** A DCV record; HTTP-method entries have no TXT fields. */
const sslValidationSchema = z.object({
  txt_name: z.string().optional(),
  txt_value: z.string().optional(),
});
const hostnameSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  status: z.string().optional().default("pending"),
  // Hostname ownership, asked for when the hostname doesn't CNAME to the
  // zone (a root domain behind an ALIAS, say). Shaped name/value, not txt_*.
  ownership_verification: z
    .object({ name: z.string(), value: z.string() })
    .optional(),
  ssl: z
    .object({
      status: z.string().optional().default("pending"),
      validation_records: z.array(sslValidationSchema).optional().default([]),
      validation_errors: z
        .array(z.object({ message: z.string() }))
        .optional()
        .default([]),
    })
    .optional(),
});
const responseSchema = z.object({
  result: hostnameSchema,
  success: z.boolean(),
});
const listSchema = z.object({
  result: z.array(hostnameSchema),
  success: z.boolean(),
});

// HTTP validation: once the hostname CNAMEs here the edge answers the
// challenge itself, so no TXT records are needed and renewals take care of
// themselves. Authority selection is Enterprise-only, so the edge picks one; a
// domain whose CAA leaves it out gets a CAA record to add instead.
const SSL_SETTINGS = { method: "http", type: "dv" } as const;
/** States where asking again re-runs validation instead of waiting it out. */
const REVALIDATE_SSL_STATUSES = new Set([
  "pending_validation",
  "validation_timed_out",
  "issuance_timed_out",
  "failed",
]);
const CAA_BLOCKED = /CAA records block issuance.*\(([^)]+)\)/i;

/** A record the domain's DNS needs before the certificate can issue. */
export interface EdgeValidationRecord {
  type: "TXT" | "CAA";
  name: string;
  value: string;
}

export interface EdgeHostnameState {
  configured: boolean;
  id?: string;
  status: "active" | "error" | "pending";
  /** Records still needed: CAA permission, hostname ownership, then DCV. */
  records: EdgeValidationRecord[];
  /** Why issuance is stuck, e.g. a CAA record that blocks the authority. */
  errors: string[];
}

function providerConfig() {
  // `||`, not `??`: an env var set to "" counts as unset.
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const zoneId =
    process.env.CLOUDFLARE_SAAS_ZONE_ID?.trim() ||
    process.env.CLOUDFLARE_ZONE_ID?.trim();
  if (!token || !zoneId) {
    console.warn(
      "Custom-domain certificates are off: set CLOUDFLARE_API_TOKEN and CLOUDFLARE_SAAS_ZONE_ID.",
    );
    return null;
  }
  return {
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    zoneId,
  };
}

export async function provisionEdgeHostname(
  hostname: string,
  id?: string | null,
): Promise<EdgeHostnameState> {
  const config = providerConfig();
  if (!config)
    return { configured: false, status: "pending", records: [], errors: [] };
  let record =
    (id ? await getHostname(config, id) : undefined) ??
    (await findHostname(config, hostname));
  if (!record) {
    const response = await fetch(endpoint(config.zoneId), {
      body: JSON.stringify({ hostname, ssl: SSL_SETTINGS }),
      headers: config.headers,
      method: "POST",
    });
    if (!response.ok)
      throw cloudflareError(
        `Custom hostname creation failed (${response.status})`,
      );
    record = responseSchema.parse(await response.json()).result;
  } else if (REVALIDATE_SSL_STATUSES.has(record.ssl?.status ?? "")) {
    // Re-sending the SSL settings re-runs validation now rather than at the
    // edge's next retry, and moves older TXT-validated hostnames to HTTP.
    const response = await fetch(`${endpoint(config.zoneId)}/${record.id}`, {
      body: JSON.stringify({ ssl: SSL_SETTINGS }),
      headers: config.headers,
      method: "PATCH",
    });
    if (!response.ok)
      throw cloudflareError(
        `Custom hostname update failed (${response.status})`,
      );
    record = responseSchema.parse(await response.json()).result;
  }
  return toState(record);
}

/** The hostname's current state without creating or changing anything. */
export async function readEdgeHostname(
  hostname: string,
  id?: string | null,
): Promise<EdgeHostnameState | null> {
  const config = providerConfig();
  if (!config) return null;
  const record =
    (id ? await getHostname(config, id) : undefined) ??
    (await findHostname(config, hostname));
  return record ? toState(record) : null;
}

export async function deleteEdgeHostname(id: string): Promise<void> {
  const config = providerConfig();
  if (!config) return;
  const response = await fetch(`${endpoint(config.zoneId)}/${id}`, {
    headers: config.headers,
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404)
    throw cloudflareError(
      `Custom hostname deletion failed (${response.status})`,
    );
}

async function getHostname(
  config: NonNullable<ReturnType<typeof providerConfig>>,
  id: string,
) {
  const response = await fetch(`${endpoint(config.zoneId)}/${id}`, {
    headers: config.headers,
  });
  if (response.status === 404) return undefined;
  if (!response.ok)
    throw cloudflareError(`Custom hostname lookup failed (${response.status})`);
  return responseSchema.parse(await response.json()).result;
}

async function findHostname(
  config: NonNullable<ReturnType<typeof providerConfig>>,
  hostname: string,
) {
  const response = await fetch(
    `${endpoint(config.zoneId)}?hostname=${encodeURIComponent(hostname)}`,
    { headers: config.headers },
  );
  if (!response.ok)
    throw cloudflareError(`Custom hostname lookup failed (${response.status})`);
  return listSchema.parse(await response.json()).result[0];
}

function endpoint(zoneId: string) {
  return `https://api.cloudflare.com/client/v4/zones/${zoneId}/custom_hostnames`;
}

function toState(record: z.infer<typeof hostnameSchema>): EdgeHostnameState {
  const sslStatus = record.ssl?.status ?? "pending";
  const ownershipDone = record.status === "active";
  const errors = (record.ssl?.validation_errors ?? []).map(
    (error) => error.message,
  );
  const records: EdgeValidationRecord[] = [];
  const blockedFor = errors
    .map((message) => CAA_BLOCKED.exec(message)?.[1])
    .find(Boolean);
  if (blockedFor) {
    records.push({
      type: "CAA",
      name: record.hostname,
      value: `0 issue "${blockedFor}"`,
    });
  }
  if (!ownershipDone && record.ownership_verification) {
    records.push({ type: "TXT", ...record.ownership_verification });
  }
  if (sslStatus !== "active") {
    for (const entry of record.ssl?.validation_records ?? []) {
      if (entry.txt_name && entry.txt_value)
        records.push({
          type: "TXT",
          name: entry.txt_name,
          value: entry.txt_value,
        });
    }
  }
  return {
    configured: true,
    id: record.id,
    status:
      ownershipDone && sslStatus === "active"
        ? "active"
        : FAILED_SSL_STATUSES.has(sslStatus)
          ? "error"
          : "pending",
    records,
    // A CAA block is listed as a record to add, so it isn't repeated here.
    errors: errors.filter((message) => !CAA_BLOCKED.test(message)),
  };
}

const FAILED_SSL_STATUSES = new Set([
  "validation_timed_out",
  "issuance_timed_out",
  "deletion_timed_out",
  "failed",
]);

function cloudflareError(message: string) {
  return new MultivrsError("internal_error", message, 502);
}
