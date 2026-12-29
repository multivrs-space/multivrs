import { describe, expect, mock, test } from "bun:test";

/** The parts of Cloudflare's class a sleeping app uses; its `stop` is only a SIGTERM. */
class FakeContainer {
  stopped = 0;
  destroyed = 0;
  constructor(
    public ctx: unknown,
    public env: unknown,
  ) {}
  async stop() {
    this.stopped += 1;
  }
  async destroy() {
    this.destroyed += 1;
  }
}
mock.module("@cloudflare/containers", () => ({ Container: FakeContainer }));
const { SwiftRustContainer } = await import("../../apps/compute-worker/src/runtime-container");

function app(running: boolean, onStorageRead: () => void = () => {}) {
  const ctx = {
    container: { running },
    storage: {
      get: async () => onStorageRead(),
      put: async () => {},
      delete: async () => {},
    },
  };
  return new SwiftRustContainer(ctx as never, {} as never) as unknown as FakeContainer & {
    onActivityExpired(): Promise<void>;
    lastVisit: number;
  };
}

describe("an idle app goes to sleep", () => {
  test("kills the container rather than sending a signal PID 1 ignores", async () => {
    const idle = app(true);
    await idle.onActivityExpired();
    expect(idle.destroyed).toBe(1);
    expect(idle.stopped).toBe(0);
  });

  test("stays up for a visitor who arrives while its logs are saved", async () => {
    const visited = app(true, () => {
      visited.lastVisit = Date.now();
    });
    await visited.onActivityExpired();
    expect(visited.destroyed).toBe(0);
  });

  test("leaves a container that already stopped alone", async () => {
    const asleep = app(false);
    await asleep.onActivityExpired();
    expect(asleep.destroyed).toBe(0);
  });
});
