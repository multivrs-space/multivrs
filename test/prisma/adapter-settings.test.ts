/**
 * Both apps must give PrismaPg plain settings, never a pg Pool. The adapter
 * only recognizes a Pool made by its own copy of pg; when an install holds two
 * copies it reads the Pool as settings and connects to localhost. With a single
 * copy a Pool works, so this checks what is passed, not whether it connects.
 */
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";

const DATABASE_URL = "postgresql://user:secret@db.example.test:5432/app";
const POOL_SETTINGS = { max: 10, idleTimeoutMillis: 20_000, connectionTimeoutMillis: 15_000 };

const received: unknown[] = [];
const savedEnv = ["DATABASE_URL", "DIRECT_URL"].map((key) => [key, process.env[key]] as const);
const savedClient = { client: globalThis.multivrsPrisma, url: globalThis.multivrsPrismaUrl };

beforeAll(async () => {
  const adapterPath = Bun.resolveSync(
    "@prisma/adapter-pg",
    fileURLToPath(new URL("../../apps/web", import.meta.url)),
  );
  const real = { ...(await import(adapterPath)) };
  // Still the real adapter, so a test file that runs later is unaffected.
  class RecordingPrismaPg extends real.PrismaPg {
    constructor(...args: unknown[]) {
      super(...args);
      received.push(args[0]);
    }
  }
  mock.module(adapterPath, () => ({ ...real, PrismaPg: RecordingPrismaPg }));
});

afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.multivrsPrisma = savedClient.client;
  globalThis.multivrsPrismaUrl = savedClient.url;
});

function expectPlainSettings(settings: unknown) {
  // A Pool from any copy of pg has its own prototype; an object literal doesn't.
  expect(Object.getPrototypeOf(settings)).toBe(Object.prototype);
  expect(settings).toMatchObject(POOL_SETTINGS);
  const { connectionString } = settings as { connectionString: string };
  expect(new URL(connectionString).host).toBe("db.example.test:5432");
}

test("the dashboard gives the Prisma adapter plain settings", async () => {
  process.env.DATABASE_URL = DATABASE_URL;
  process.env.DIRECT_URL = DATABASE_URL;
  globalThis.multivrsPrisma = undefined;
  received.length = 0;
  // The query string loads a fresh copy, even if another test file loaded it.
  const fresh = "../../apps/web/src/lib/prisma.ts?adapter-settings";
  await import(fresh);
  expect(received).toHaveLength(1);
  expectPlainSettings(received[0]);
});

test("the VRS Pay API gives the Prisma adapter plain settings", async () => {
  received.length = 0;
  const { createDb } = await import("../../apps/vrs-pay-api/src/db/client");
  createDb(DATABASE_URL);
  expect(received).toHaveLength(1);
  expectPlainSettings(received[0]);
});
