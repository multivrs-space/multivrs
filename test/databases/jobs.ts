/**
 * The job image from infra/database-jobs, and a stand-in for the cloud
 * account around it: a folder as the backup store, and a task runner that
 * runs the image in Docker. The app's own AWS clients talk to it.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Run one job in its image against a server, with a local folder as the store. */
export async function job(
  version: string,
  store: string,
  command: string,
  env: Record<string, string> = {},
  image = process.env.DATABASES_TEST_JOBS_IMAGE ?? "",
) {
  const args = [
    "run",
    "--rm",
    "--network",
    process.env.DATABASES_TEST_NETWORK ?? "",
    "-v",
    `${store}:/backups`,
    "-e",
    "BACKUP_DIR=/backups",
    "-e",
    `PGHOST=pg${version}`,
    "-e",
    "PGUSER=postgres",
    "-e",
    `PGPASSWORD=${process.env.DATABASES_TEST_PASSWORD ?? ""}`,
    "-e",
    "PGDATABASE=postgres",
    "-e",
    "PGSSLMODE=disable",
    ...Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    image,
    // The image's entrypoint is jobs.sh; this is its command.
    command,
  ];
  const child = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, log: out + err };
}

type Task = { taskArn: string; lastStatus: string; containers: { exitCode?: number }[] };
type RunTask = {
  overrides: {
    containerOverrides: { command: string[]; environment: { name: string; value: string }[] }[];
  };
};

/** Start the stand-in and point the app's environment at it. */
export function startCloud(version: string) {
  const store = mkdtempSync(join(tmpdir(), "multivrs-cloud-"));
  const tasks = new Map<string, Task>();
  const running: Promise<unknown>[] = [];
  const commands: string[] = [];
  let failNext = false;

  function runTask(input: RunTask): Task {
    const override = input.overrides.containerOverrides[0];
    const command = override?.command[0] ?? "";
    const taskArn = `arn:aws:ecs:task/${crypto.randomUUID()}`;
    const task: Task = { taskArn, lastStatus: "RUNNING", containers: [{}] };
    tasks.set(taskArn, task);
    commands.push(command);
    const env = Object.fromEntries(
      (override?.environment ?? []).map(({ name, value }) => [name, value]),
    );
    if (failNext) {
      failNext = false;
      env.PGPASSWORD = "wrong";
    }
    running.push(
      job(version, store, command, env).then(({ code, log }) => {
        task.lastStatus = "STOPPED";
        task.containers = [{ exitCode: code }];
        if (code !== 0) console.log(`job ${command} failed: ${log}`);
      }),
    );
    return task;
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const target = request.headers.get("x-amz-target");
      if (target) {
        const input = await request.json();
        const json = target.endsWith(".RunTask")
          ? { tasks: [runTask(input)], failures: [] }
          : { tasks: input.tasks.flatMap((arn: string) => tasks.get(arn) ?? []) };
        return Response.json(json, { headers: { "content-type": "application/x-amz-json-1.1" } });
      }
      const url = new URL(request.url);
      const key = url.pathname.split("/").slice(2).join("/");
      if (request.method === "HEAD") {
        const path = join(store, key);
        if (!existsSync(path)) return new Response(null, { status: 404 });
        // Bun answers HEAD with the length of the body it's given.
        return new Response(Bun.file(path));
      }
      if (request.method === "POST" && url.searchParams.has("delete")) {
        for (const [, name] of (await request.text()).matchAll(/<Key>(.*?)<\/Key>/g)) {
          rmSync(join(store, name ?? ""), { force: true });
        }
        return new Response("<DeleteResult/>", { headers: { "content-type": "application/xml" } });
      }
      const prefix = url.searchParams.get("prefix") ?? "";
      const contents = keys(prefix).map(
        (name) =>
          `<Contents><Key>${name}</Key><Size>${statSync(join(store, name)).size}</Size></Contents>`,
      );
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${contents.join("")}</ListBucketResult>`,
        { headers: { "content-type": "application/xml" } },
      );
    },
  });

  function keys(prefix: string): string[] {
    const folder = join(store, prefix);
    return existsSync(folder) ? readdirSync(folder).map((name) => `${prefix}${name}`) : [];
  }

  Object.assign(process.env, {
    AWS_ENDPOINT_URL: `http://127.0.0.1:${server.port}`,
    DATABASES_AWS_ACCESS_KEY_ID: "test",
    DATABASES_AWS_SECRET_ACCESS_KEY: "test",
    DATABASES_AWS_REGION: "us-east-1",
    DATABASES_BACKUP_BUCKET: "backups",
    DATABASES_JOBS_CLUSTER: "jobs",
    DATABASES_JOBS_SUBNETS: "subnet",
    DATABASES_JOBS_SECURITY_GROUP: "group",
    DATABASES_ADMIN_TASK: "jobs",
  });

  return {
    commands,
    keys,
    /** Make the next job's login fail, as a server that's gone would. */
    failNextJob: () => {
      failNext = true;
    },
    /** Wait for every job started so far. */
    idle: () => Promise.all(running),
    stop: async () => {
      await Promise.all(running);
      await server.stop(true);
      rmSync(store, { recursive: true, force: true });
    },
  };
}
