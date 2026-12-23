/**
 * The app and the real API service together, for one test file: an account
 * with one database, somewhere to sign in, and the service answering for it.
 */
import { randomBytes } from "node:crypto";
import { runDatabaseQuery } from "../../apps/web/src/lib/databases/postgres-server";

export const base64url = (value: unknown) =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

export type Harness = Awaited<ReturnType<typeof startApi>>;

export async function startApi(name: string, functions: Record<string, string> = {}) {
  process.env.ENVIRONMENT_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  process.env.MULTIVRS_DATA_API_URL = "http://data.test";
  const { prisma } = await import("../../apps/web/src/lib/prisma");
  const services = await import("../../apps/web/src/lib/services/project-database.service");
  const api = await import("../../apps/web/src/lib/services/project-database-api.service");
  const signer = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", signer.publicKey);
  const issuer: ReturnType<typeof Bun.serve> = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ url }) =>
      Response.json(
        url.endsWith("openid-configuration")
          ? { issuer: issuer.url.origin, jwks_uri: `${issuer.url.origin}/keys` }
          : { keys: [{ ...jwk, alg: "ES256", kid: "one", use: "sig" }] },
      ),
  });
  const control = Bun.serve({
    port: 0,
    hostname: "localhost",
    async fetch(request) {
      if (request.headers.get("authorization") !== "Bearer control") {
        return new Response(null, { status: 401 });
      }
      if (request.url.endsWith("/functions")) {
        if (request.method === "GET") return Response.json(await api.databasesWithFunctions());
        const { databaseId } = (await request.json()) as { databaseId: string };
        await api.databaseHasFunctions(databaseId);
        return Response.json(null);
      }
      const { key } = (await request.json()) as { key: string };
      const found = await api.databaseByApiKey(key);
      return found ? Response.json(found) : new Response(null, { status: 404 });
    },
  });
  const username = `${name}-${crypto.randomUUID().slice(0, 8)}`;
  const user = await prisma.user.create({
    data: { email: `${username}@example.test`, name: username, username },
  });
  const { id: database } = await services.createProjectDatabase(user.id, {
    account: username,
    development: false,
    name: "app",
  });
  const login = async () =>
    services.loginOf(await prisma.projectDatabase.findUniqueOrThrow({ where: { id: database } }));

  const probe = Bun.serve({ fetch: () => new Response(), port: 0 });
  const { port } = probe;
  probe.stop(true);
  const base = `http://127.0.0.1:${port}`;
  const start = () =>
    Bun.spawn([process.env.DATABASES_TEST_API_BINARY ?? ""], {
      env: {
        ...functions,
        CONTROL_PLANE_TOKEN: "control",
        CONTROL_PLANE_URL: `http://localhost:${control.port}`,
        DATA_API_ALLOW_LOCAL_ISSUERS: "1",
        DATA_API_DATABASE_CA: process.env.DATABASES_TEST_CA ?? "",
        DATA_API_LISTEN: `127.0.0.1:${port}`,
        RUST_LOG: "warn",
      },
      stderr: "inherit",
      stdout: "inherit",
    });
  const answers = async () => {
    for (let tries = 0; tries < 50; tries += 1) {
      if (await fetch(`${base}/healthz`).catch(() => null)) return;
      await Bun.sleep(100);
    }
  };
  let service = start();
  await answers();

  return {
    api,
    base,
    database,
    issuer: issuer.url.origin,
    login,
    owner: { id: user.id, username },
    prisma,
    services,
    sql: async (text: string) => runDatabaseQuery(await login(), text),
    /** Trust the sign-ins `token` makes. */
    trust: () =>
      prisma.projectDatabase.update({
        where: { id: database },
        data: { apiAudience: "my-app", apiIssuer: issuer.url.origin },
      }),
    async token(sub: string, claims: Record<string, unknown> = {}, key = signer.privateKey) {
      const body = `${base64url({ alg: "ES256", kid: "one" })}.${base64url({
        iss: issuer.url.origin,
        aud: "my-app",
        exp: Math.floor(Date.now() / 1000) + 60,
        sub,
        ...claims,
      })}`;
      const signature = await crypto.subtle.sign(
        { hash: "SHA-256", name: "ECDSA" },
        key,
        Buffer.from(body),
      );
      return `${body}.${Buffer.from(signature).toString("base64url")}`;
    },
    /** As a deploy of ours does: stop the service, and start it again. */
    async restart(meanwhile?: () => Promise<unknown>) {
      service.kill();
      await service.exited;
      await meanwhile?.();
      service = start();
      await answers();
    },
    async stop() {
      service.kill();
      issuer.stop(true);
      control.stop(true);
      await services.deleteProjectDatabase(user.id, database).catch(() => undefined);
      await prisma.user.delete({ where: { id: user.id } });
    },
  };
}
