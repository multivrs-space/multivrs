import { afterAll, describe, expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import { type Connection, connect, type Member, type Message } from "../src/client";
import { createRealtime } from "../src/index";

/**
 * Against a real edge worker: run it with REALTIME_SECRET=local-only-secret
 * and give its address, such as REALTIME_TEST_URL=ws://localhost:8799.
 */
const edge = process.env.REALTIME_TEST_URL;
const open: Connection[] = [];

function pass(claims: Record<string, unknown>) {
  const body = Buffer.from(
    JSON.stringify({
      user: null,
      listen: ["room:*"],
      send: ["room:*"],
      expires: Math.floor(Date.now() / 1000) + 60,
      connections: 10,
      ...claims,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", "local-only-secret").update(body).digest("base64url");
  return { token: `${body}.${signature}`, url: `${edge}/_multivrs/realtime` };
}

async function person(claims: Record<string, unknown>) {
  let passes = 0;
  const connection = await new Promise<Connection>((resolve) => {
    const made = connect({
      onStatus: (status) => status === "connected" && resolve(made),
      pass: async () => {
        passes += 1;
        return pass(claims);
      },
    });
    open.push(made);
  });
  return { connection, passes: () => passes };
}

const until = async (done: () => boolean) => {
  for (let tries = 0; !done(); tries += 1) {
    if (tries > 200) throw new Error("It never happened");
    await Bun.sleep(25);
  }
};

afterAll(() => {
  for (const connection of open) connection.close();
});

describe.if(Boolean(edge))("realtime", () => {
  test("messages, presence and leaving", async () => {
    const project = randomUUID();
    const ada = await person({ project, user: "ada" });
    const heard: Message[] = [];
    let here: Member[] = [];
    const room = ada.connection.channel("room:1");
    room.on("*", (message) => heard.push(message));
    room.onMembers((members) => {
      here = members;
    });
    await until(() => here.length === 1);

    const bob = await person({ project, user: "bob" });
    const bobs = bob.connection.channel("room:1");
    await bobs.setPresence({ cursor: 4 });
    await bobs.send("said", { text: "héllo" });
    await until(() => heard.length === 1);
    expect(heard[0]).toMatchObject({
      data: { text: "héllo" },
      event: "said",
      from: { user: "bob" },
    });
    await until(() => here.some((one) => one.user === "bob" && one.presence !== null));

    bob.connection.close();
    await until(() => here.length === 1);

    // Another project's rooms are other rooms.
    const eve = await person({ project: randomUUID(), user: "eve" });
    await eve.connection.channel("room:1").send("said", "from elsewhere");
    await Bun.sleep(200);
    expect(heard).toHaveLength(1);
  });

  test("holds people to their pass", async () => {
    const project = randomUUID();
    const reader = await person({ project, send: [] });
    const errors: string[] = [];
    reader.connection.channel("secret").onError((error) => errors.push(error.message));
    await until(() => errors.length === 1);
    expect(errors[0]).toContain("may not listen to secret");
    expect(reader.connection.channel("room:1").send("said")).rejects.toThrow("may not send");
  });

  test("refuses connections past the limit and comes back after a pass runs out", async () => {
    const project = randomUUID();
    const expires = () => Math.floor(Date.now() / 1000) + 2;
    let passes = 0;
    const joined: number[] = [];
    const connection = connect({
      pass: async () => {
        passes += 1;
        return pass({ connections: 1, expires: expires(), project });
      },
    });
    open.push(connection);
    const room = connection.channel("room:1");
    room.onMembers((members) => joined.push(members.length));
    await until(() => joined.includes(1));

    const response = await fetch(`${edge?.replace("ws", "http")}/_multivrs/realtime`, {
      headers: {
        "sec-websocket-protocol": `multivrs-realtime, ${pass({ connections: 1, project }).token}`,
        upgrade: "websocket",
      },
    }).catch(() => null);
    if (response) expect(response.status).toBe(429);

    await Bun.sleep(2_100);
    await room.send("late").catch(() => {});
    await until(() => passes === 2);
  });

  test("a server sends with its own pass, made once", async () => {
    const project = randomUUID();
    let asked = 0;
    const api = Bun.serve({
      fetch: () => {
        asked += 1;
        const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
        return Response.json({ ...pass({ listen: [], project, send: ["*"] }), expiresAt });
      },
      port: 0,
    });
    const ada = await person({ project });
    const heard: Message[] = [];
    let here = 0;
    const room = ada.connection.channel("room:1");
    room.on("paid", (message) => heard.push(message));
    room.onMembers((members) => {
      here = members.length;
    });
    await until(() => here === 1);
    const realtime = createRealtime({ apiUrl: api.url.href, projectKey: "sk_proj_test" });
    expect(await realtime.send("room:1", "paid", { amount: 5 })).toBe(1);
    expect(await realtime.send("room:2", "paid")).toBe(0);
    await until(() => heard.length === 1);
    expect(heard[0]).toEqual({ data: { amount: 5 }, event: "paid", from: null });
    expect(asked).toBe(1);
    api.stop();
  });
});
