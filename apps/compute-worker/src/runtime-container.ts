import { Container } from "@cloudflare/containers";
import {
  type AwakeMark,
  closeAwake,
  openAwake,
  SLEEP_AFTER_SECONDS,
  visitAwake,
} from "./awake-usage";
import type { RuntimeRequest } from "./request";
import {
  newestEntries,
  type RuntimeLogLine,
  readWholeTraces,
  toErrorEntries,
  toLogLines,
} from "./runtime-log-lines";
import type { Env } from "./types";

const APP_ROOT = "/runtime/app";
const PORT = 8080;
/** How long a confirmed-running app is trusted before checking it again. */
const TRUST_MS = 30_000;
/** Runtime logs are drained at most this often, not after every request. */
const FLUSH_EVERY_MS = 5_000;
/** A start that hasn't finished by now is taken to have died with its request. */
const START_LEASE_MS = 90_000;
type RuntimeState = Pick<
  RuntimeRequest,
  "artifactHash" | "deploymentId" | "entrypoint" | "environment" | "runtime"
>;

export class SwiftRustContainer extends Container<Env> {
  defaultPort = PORT;
  /**
   * Asleep costs nothing; awake is billed by the second, to the project
   * (see awake-usage.ts). Production sites that prevent cold starts are
   * woken as visitors arrive (`keepAwake`), so the app needn't idle long
   * between them.
   */
  sleepAfter = SLEEP_AFTER_SECONDS;
  /**
   * Apps call out when they render (a CMS, an API, a database), as they do on
   * any host. Without internet every such request hung until it timed out and
   * the page failed after ~10 seconds.
   */
  enableInternet = true;
  private flushPromise?: Promise<void>;
  private lastFlush = 0;
  /** The runtime this instance last confirmed serving, and when. */
  private confirmed?: { key: string; at: number };
  /** The install-and-start in flight, so concurrent requests don't start a second app. */
  private starting?: { key: string; at: number; done: Promise<void>; finish: () => void };
  /** Who this app's awake time is billed to, as the latest visit said. */
  private billedTo?: { projectId: string; runtime: string };
  /** Awake time not yet written; `undefined` until read from storage. */
  private awake?: AwakeMark | null;
  /** When a request last asked for the app. */
  private lastVisit = 0;

  /**
   * No visits for `sleepAfter`: put the app to sleep. The default sends
   * SIGTERM, which the image's main process (`sleep infinity`, as PID 1)
   * ignores, so idle apps stayed awake, and billed, until the next deploy.
   * `destroy` kills the container, which nothing inside it can ignore.
   */
  override async onActivityExpired(): Promise<void> {
    if (!this.runtime.running) return;
    const expiredAt = Date.now();
    await this.flushRuntimeLogs().catch(() => undefined);
    // A visitor arrived while the last logs were being saved: stay up.
    if (this.lastVisit >= expiredAt) return;
    this.confirmed = undefined;
    await this.destroy();
  }

  /** A warm-up request: count it as activity, so the app stays up for the visit. */
  async keepAwake(): Promise<void> {
    this.renewActivityTimeout();
  }

  /**
   * Whether this exact runtime is up. Recently confirmed means yes with no
   * round trips into the container; otherwise the process and port are
   * checked. A request that then fails calls `forgetRuntime` and retries.
   */
  async ensureRuntime(state: RuntimeState, projectId?: string): Promise<boolean> {
    this.lastVisit = Date.now();
    await this.noteVisit(state.runtime, projectId);
    const key = JSON.stringify(state);
    const recent = this.confirmed;
    if (recent?.key === key && Date.now() - recent.at < TRUST_MS && this.runtime.running) {
      return true;
    }
    await this.ensureContainer();
    const current = await this.ctx.storage.get<RuntimeState>("runtimeState");
    const pid = await this.ctx.storage.get<number>("runtimePid");
    if (JSON.stringify(current) !== key || !pid || !(await this.isAlive(pid))) {
      this.confirmed = undefined;
      return false;
    }
    await this.waitForPort({ portToCheck: PORT, retries: 4, waitInterval: 100 });
    this.confirmed = { key, at: Date.now() };
    return true;
  }

  override async onStart(): Promise<void> {
    const now = Date.now();
    // A stop that was never reported ends before this start.
    await this.closeAwakeMark(now);
    if (!this.billedTo) return;
    this.awake = openAwake(this.billedTo.projectId, this.billedTo.runtime, now);
    await this.ctx.storage.put("awake", this.awake);
  }

  override async onStop(): Promise<void> {
    await this.closeAwakeMark(Date.now());
  }

  /** A request to the app failed: check it properly before trusting it again. */
  async forgetRuntime(): Promise<void> {
    this.confirmed = undefined;
  }

  /**
   * Claim the right to install and start this runtime. Requests that arrive
   * while another is starting it wait for that start instead of running their
   * own: two starts used to wipe each other's files and leave a second server
   * crashing on the port the first held. Returns the lease to hand back to
   * `endStart`, or null when the runtime came up meanwhile and the caller has
   * nothing to do.
   */
  async beginStart(state: RuntimeState): Promise<number | null> {
    const key = JSON.stringify(state);
    while (this.starting && Date.now() - this.starting.at < START_LEASE_MS) {
      const current = this.starting;
      await Promise.race([
        current.done,
        new Promise((resolve) => setTimeout(resolve, START_LEASE_MS)),
      ]);
      if (this.starting === current) break; // its request died: take over
      if (this.confirmed?.key === key) return null;
    }
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const at = Date.now();
    this.starting = { key, at, done, finish };
    return at;
  }

  /**
   * The start claimed with `beginStart` is over, whether it worked or not. A
   * stale lease (taken over after it expired) leaves the newer start alone.
   */
  async endStart(lease: number): Promise<void> {
    if (this.starting?.at !== lease) return;
    this.starting.finish();
    this.starting = undefined;
  }

  async prepareRuntime(): Promise<void> {
    this.confirmed = undefined;
    await this.ensureContainer();
    await this.stopRuntime();
    // A fresh or woken container has no app folder yet: create it, then empty it.
    const cleaned = await this.runtime.exec(
      ["sh", "-c", 'mkdir -p "$1" && find "$1" -mindepth 1 -delete', "sh", APP_ROOT],
      { stdout: "ignore", stderr: "pipe" },
    );
    const result = await cleaned.output();
    if (result.exitCode !== 0) {
      const detail = new TextDecoder().decode(result.stderr).trim();
      throw new Error(`Could not clear the runtime directory: ${detail || "unknown error"}`);
    }
  }

  /** Unpack the whole app from one streamed archive (see tar-stream.ts). */
  async installArchive(archive: ReadableStream<Uint8Array>): Promise<void> {
    const unpack = await this.runtime.exec(["sh", "-c", 'tar -x -C "$1"', "sh", APP_ROOT], {
      stdin: archive,
      stdout: "ignore",
      stderr: "pipe",
    });
    const result = await unpack.output();
    if (result.exitCode !== 0) {
      const detail = new TextDecoder().decode(result.stderr).trim();
      throw new Error(`Could not unpack the app: ${detail || "unknown error"}`);
    }
  }

  async installFile(path: string, body: ReadableStream<Uint8Array>): Promise<void> {
    const destination = `${APP_ROOT}/${path}`;
    const upload = await this.runtime.exec(
      ["sh", "-c", 'mkdir -p "$(dirname "$1")" && tee "$1"', "sh", destination],
      { stdin: body, stdout: "ignore", stderr: "ignore" },
    );
    if ((await upload.exitCode) !== 0) throw new Error(`Could not install ${path}`);
  }

  async activateRuntime(state: RuntimeState): Promise<void> {
    const executable = `${APP_ROOT}/${state.entrypoint}`;
    const chmod = await this.runtime.exec(["chmod", "0555", executable], { stdout: "ignore" });
    if ((await chmod.exitCode) !== 0) throw new Error("Runtime entrypoint is missing");
    await this.startRuntime(state);
  }

  async flushRuntimeLogs(): Promise<void> {
    if (this.flushPromise) return this.flushPromise;
    if (Date.now() - this.lastFlush < FLUSH_EVERY_MS) return;
    this.lastFlush = Date.now();
    this.flushPromise = this.flushRuntimeLogsOnce().finally(() => {
      this.flushPromise = undefined;
    });
    return this.flushPromise;
  }

  private async startRuntime(state: RuntimeState): Promise<void> {
    const executable = `${APP_ROOT}/${state.entrypoint}`;
    const command = runtimeCommand(state.runtime, executable);
    const process = await this.runtime.exec(
      [
        "sh",
        "-c",
        'exec "$@" >> "$MULTIVRS_STDOUT_LOG" 2>> "$MULTIVRS_STDERR_LOG"',
        "sh",
        ...command,
      ],
      {
        cwd: APP_ROOT,
        env: {
          ...state.environment,
          BUNDLE_GEMFILE: `${APP_ROOT}/Gemfile`,
          BUNDLE_PATH: `${APP_ROOT}/vendor/bundle`,
          HOST: "0.0.0.0",
          MULTIVRS: "1",
          MULTIVRS_STDERR_LOG: "/tmp/multivrs-runtime.stderr",
          MULTIVRS_STDOUT_LOG: "/tmp/multivrs-runtime.stdout",
          PORT: String(PORT),
          PYTHONPATH: `${APP_ROOT}/vendor`,
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    await this.ctx.storage.put("runtimePid", process.pid);
    await this.ctx.storage.put("runtimeState", state);
    await this.waitForPort({ portToCheck: PORT, retries: 60, waitInterval: 250 });
    this.confirmed = { key: JSON.stringify(state), at: Date.now() };
  }

  private async stopRuntime(): Promise<void> {
    // Every process started from the app folder, not just the one on record:
    // an earlier double start could leave a server holding the port that the
    // stored pid no longer names. The image has no kill or pkill binaries, so
    // this walks /proc with the shell's built-ins.
    await this.runtime.exec(
      [
        "sh",
        "-c",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion, not JS.
        'for d in /proc/[0-9]*; do p="${d#/proc/}"; [ "$p" = "$$" ] && continue; ' +
          'case "$(tr "\\0" " " < "$d/cmdline" 2>/dev/null)" in *"$1"/*) kill "$p" 2>/dev/null;; esac; done',
        "sh",
        APP_ROOT,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    await this.ctx.storage.delete("runtimePid");
    await this.ctx.storage.delete("runtimeState");
  }

  private async flushRuntimeLogsOnce(): Promise<void> {
    const state = await this.ctx.storage.get<RuntimeState>("runtimeState");
    if (!state || !this.runtime.running) return;
    const [stdout, stderr] = await Promise.all([
      this.drainLogFile("/tmp/multivrs-runtime.stdout"),
      readWholeTraces(() => this.drainLogFile("/tmp/multivrs-runtime.stderr")),
    ]);
    const pending = await this.ctx.storage.get<RuntimeLogLine[]>("pendingRuntimeLogs");
    const logs = newestEntries([
      ...(pending ?? []),
      ...toLogLines(stdout, "info"),
      ...toErrorEntries(stderr),
    ]);
    if (!logs.length) return;
    await this.ctx.storage.put("pendingRuntimeLogs", logs);
    const endpoint = new URL("/api/runtime/logs", this.env.CONTROL_PLANE_URL);
    const headers = new Headers({ "content-type": "application/json" });
    if (this.env.CONTROL_PLANE_TOKEN) {
      headers.set("authorization", `Bearer ${this.env.CONTROL_PLANE_TOKEN}`);
    }
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ deploymentId: state.deploymentId, logs }),
    });
    if (!response.ok) throw new Error(`Runtime log ingestion returned ${response.status}`);
    await this.ctx.storage.delete("pendingRuntimeLogs");
  }

  private async drainLogFile(path: string): Promise<string> {
    const process = await this.runtime.exec(
      ["sh", "-c", 'test -f "$1" && tail -c 262144 "$1"; : > "$1"', "sh", path],
      { stdout: "pipe", stderr: "ignore" },
    );
    const output = await process.output();
    return new TextDecoder().decode(output.stdout);
  }

  /**
   * A visit to this app. While it's awake, its time is written about once a
   * minute; the last visit also bounds the time written when it stops.
   */
  private async noteVisit(runtime: string, projectId?: string): Promise<void> {
    if (projectId) this.billedTo = { projectId, runtime };
    if (!this.billedTo || !this.ctx.container?.running) return;
    const now = Date.now();
    const mark = await this.awakeMark();
    const next = mark
      ? visitAwake(this.env.USAGE_ANALYTICS, mark, now)
      : openAwake(this.billedTo.projectId, this.billedTo.runtime, now);
    this.awake = next;
    if (next.since !== mark?.since) await this.ctx.storage.put("awake", next);
  }

  private async closeAwakeMark(now: number): Promise<void> {
    const mark = await this.awakeMark();
    if (!mark) return;
    closeAwake(this.env.USAGE_ANALYTICS, mark, now);
    this.awake = null;
    await this.ctx.storage.delete("awake");
  }

  private async awakeMark(): Promise<AwakeMark | null> {
    if (this.awake === undefined) {
      this.awake = (await this.ctx.storage.get<AwakeMark>("awake")) ?? null;
    }
    return this.awake;
  }

  private async ensureContainer(): Promise<void> {
    if (!this.runtime.running) await this.start({ enableInternet: this.enableInternet });
  }

  private async isAlive(pid: number): Promise<boolean> {
    const check = await this.runtime.exec(["sh", "-c", 'kill -0 "$1"', "sh", String(pid)], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return (await check.exitCode) === 0;
  }

  private get runtime(): NonNullable<(typeof this.ctx)["container"]> {
    const runtime = this.ctx.container;
    if (!runtime) throw new Error("Runtime container binding is unavailable");
    return runtime;
  }
}

function runtimeCommand(runtime: RuntimeState["runtime"], entrypoint: string): string[] {
  if (runtime === "node") return ["node", entrypoint];
  if (runtime === "python") return ["python3", entrypoint];
  if (runtime === "ruby") return ["bundle", "exec", "ruby", entrypoint];
  if (runtime === "bun" && /\.[cm]?[jt]sx?$/.test(entrypoint)) return ["bun", entrypoint];
  return [entrypoint];
}
