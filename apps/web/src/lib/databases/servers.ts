import "server-only";
import { ConfigurationError, ValidationError } from "@multivrs/error-utils";
import { z } from "zod";
import {
  type DatabaseLocationOption,
  databaseLocationLabel,
} from "@/features/dashboard/constants/database-options";

/**
 * The shared Postgres servers customer databases live on: one per location
 * and Postgres version. Each is created only once customers need it, so the
 * list comes from the environment (Terraform writes it), never from code.
 */
export interface DatabaseServer {
  /** e.g. "iad1-pg17"; stored on each database. */
  id: string;
  /** Short location code, e.g. "iad1". */
  location: string;
  /** Postgres major version, e.g. "17". */
  version: string;
  /** What customers connect to, a name under our own domain. */
  host: string;
  /** What the dashboard connects to, the server's own address. */
  adminHost: string;
  port: number;
  adminUser: string;
  /** The secret the admin password is kept in; AWS changes it weekly. */
  adminSecretArn: string | null;
  /** Only for a local server, where the password is in the URL. */
  adminPassword: string | null;
  ssl: boolean;
  logGroup: string | null;
  /** The task that backs up this server and restores onto it. */
  backupTaskDefinition: string | null;
}

const serverSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,40}$/),
  location: z.string().regex(/^[a-z0-9]{2,12}$/),
  version: z.string().regex(/^\d{2}$/),
  host: z.string().min(1),
  adminHost: z.string().min(1),
  port: z.coerce.number().int().positive().default(5432),
  adminUser: z.string().min(1),
  adminSecretArn: z.string().min(1),
  logGroup: z.string().min(1).optional(),
  backupTaskDefinition: z.string().min(1).optional(),
});

let cache: { raw: string; servers: DatabaseServer[] } | undefined;

/** Every configured server, default first. Empty where none is set up. */
export function databaseServers(): DatabaseServer[] {
  const raw = process.env.DATABASES_SERVERS?.trim();
  if (raw) {
    if (cache?.raw === raw) return cache.servers;
    const parsed = z.array(serverSchema).safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new ConfigurationError("DATABASES_SERVERS isn't valid");
    }
    const servers = parsed.data.map(
      (server): DatabaseServer => ({
        ...server,
        adminPassword: null,
        ssl: true,
        logGroup: server.logGroup ?? null,
        backupTaskDefinition: server.backupTaskDefinition ?? null,
      }),
    );
    cache = { raw, servers };
    return servers;
  }
  const local = localServer();
  return local ? [local] : [];
}

/** A server on this machine for development, from one admin URL. */
function localServer(): DatabaseServer | null {
  const value = process.env.DATABASES_ADMIN_URL;
  if (!value) return null;
  const url = new URL(value);
  const version = process.env.DATABASES_ADMIN_VERSION || "17";
  return {
    id: `local-pg${version}`,
    location: "local",
    version,
    host: process.env.DATABASES_PUBLIC_HOST || url.hostname,
    adminHost: url.hostname,
    port: Number(url.port || 5432),
    adminUser: decodeURIComponent(url.username),
    adminSecretArn: null,
    adminPassword: decodeURIComponent(url.password),
    ssl: url.searchParams.get("sslmode") !== "disable",
    logGroup: null,
    backupTaskDefinition: null,
  };
}

export function databaseServerConfigured(): boolean {
  return databaseServers().length > 0;
}

/** The server a database lives on. */
export function serverById(id: string): DatabaseServer {
  const server = databaseServers().find((candidate) => candidate.id === id);
  if (!server) {
    throw new ConfigurationError(
      "This database's server isn't available in this environment",
    );
  }
  return server;
}

/** The server for a location and version, or the default without them. */
export function serverFor(
  location?: string | null,
  version?: string | null,
): DatabaseServer {
  const servers = databaseServers();
  const server =
    location || version
      ? servers.find(
          (candidate) =>
            (!location || candidate.location === location) &&
            (!version || candidate.version === version),
        )
      : servers[0];
  if (!server) {
    throw new ValidationError(
      "That location and Postgres version aren't available",
    );
  }
  return server;
}

/** The locations and versions customers can pick, in configured order. */
export function databaseLocationOptions(): DatabaseLocationOption[] {
  const options: DatabaseLocationOption[] = [];
  for (const server of databaseServers()) {
    let option = options.find((item) => item.location === server.location);
    if (!option) {
      option = {
        location: server.location,
        label: databaseLocationLabel(server.location),
        versions: [],
      };
      options.push(option);
    }
    if (!option.versions.includes(server.version)) {
      option.versions.push(server.version);
    }
  }
  return options;
}
