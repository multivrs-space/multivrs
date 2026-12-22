import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import nodemailer from "nodemailer";
import { stillGood } from "../src/certificate";
import { smtpConfig } from "../src/config";
import type { Submission } from "../src/message";
import { smtpServer } from "../src/server";

const PASSWORD = "a-password-for-this-test";
const dir = mkdtempSync(join(tmpdir(), "smtp-"));
const made = (days: number) => {
  const [key, cert] = [join(dir, `${days}.key`), join(dir, `${days}.crt`)];
  const args = `req -x509 -newkey rsa:2048 -nodes -subj /CN=localhost -addext subjectAltName=DNS:localhost`;
  execFileSync("openssl", [...args.split(" "), "-days", `${days}`, "-keyout", key, "-out", cert], {
    stdio: "ignore",
  });
  return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
};
const certificate = made(90);

let answer: () => Response = () => Response.json({ id: "1" }, { status: 202 });
let sent: Submission[] = [];
let slowly: () => Promise<void> = async () => undefined;
const dashboard = Bun.serve({
  port: 0,
  async fetch(request) {
    const good = request.headers.get("authorization") === `Bearer ${PASSWORD}`;
    if (request.url.endsWith("/auth")) {
      const { username } = (await request.json()) as { username: string };
      if (username === "down") return new Response("", { status: 503 });
      return new Response("{}", { status: good && username === "mlv_1" ? 200 : 401 });
    }
    sent.push((await request.json()) as Submission);
    await slowly();
    return answer();
  },
});

const config = smtpConfig({
  CONTROL_PLANE_URL: `http://localhost:${dashboard.port}`,
  SMTP_TLS_CERT: certificate.cert,
  SMTP_TLS_KEY: certificate.key,
});
const listening = async (secure: boolean) => {
  const server = smtpServer(config, certificate, secure);
  const listener = server.listen(0);
  await new Promise((ready) => listener.once("listening", ready));
  return { server, port: (listener.address() as { port: number }).port };
};
const [plain, secure] = await Promise.all([listening(false), listening(true)]);

function mailer(options: { user?: string; pass?: string; secure?: boolean; tls?: boolean } = {}) {
  return nodemailer.createTransport({
    host: "localhost",
    port: options.secure ? secure.port : plain.port,
    secure: options.secure ?? false,
    ignoreTLS: options.tls === false,
    requireTLS: options.tls !== false,
    auth: { user: options.user ?? "mlv_1", pass: options.pass ?? PASSWORD },
    tls: { ca: certificate.cert },
  });
}
const letter = {
  from: '"Acme, Inc." <Hello@Acme.com>',
  to: "ada@example.com",
  subject: "Hi",
  text: "Hello",
};
const refusal = async (sending: Promise<unknown>) => {
  const error = (await sending.then(
    () => null,
    (error) => error,
  )) as { responseCode?: number; message: string } | null;
  return { code: error?.responseCode, message: error?.message ?? "" };
};

beforeEach(() => {
  sent = [];
  slowly = async () => undefined;
  answer = () => Response.json({ id: "1" }, { status: 202 });
});
afterAll(async () => {
  plain.server.close();
  secure.server.close();
  await dashboard.stop(true);
  rmSync(dir, { recursive: true });
});

describe("sending", () => {
  test("works with STARTTLS and with TLS from the start", async () => {
    await mailer().sendMail(letter);
    await mailer({ secure: true }).sendMail(letter);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      from: "hello@acme.com",
      fromName: "Acme, Inc.",
      to: ["ada@example.com"],
      subject: "Hi",
    });
  });

  test("BCC reaches the hidden people and stays hidden", async () => {
    await mailer().sendMail({ ...letter, cc: "Grace <grace@example.com>", bcc: "eve@example.com" });
    expect(sent[0]).toMatchObject({
      to: ["ada@example.com"],
      cc: ["grace@example.com"],
      bcc: ["eve@example.com"],
    });
  });

  test("only goes to who was asked for, not everyone the headers name", async () => {
    const envelope = { from: "hello@acme.com", to: ["grace@example.com"] };
    await mailer().sendMail({ ...letter, to: "ada@example.com, grace@example.com", envelope });
    expect(sent[0]).toMatchObject({ to: ["grace@example.com"], cc: [], bcc: [] });
  });

  test("hidden people alone: one is fine, several aren't shown to each other", async () => {
    await mailer().sendMail({ ...letter, to: undefined, bcc: "ada@example.com" });
    expect(sent[0]).toMatchObject({ to: ["ada@example.com"], bcc: [] });
    const several = { ...letter, to: undefined, bcc: "ada@example.com, eve@example.com" };
    expect((await refusal(mailer().sendMail(several))).code).toBe(550);
    expect(sent).toHaveLength(1);
  });

  test("attachments, pictures in the message and Reply-To are kept", async () => {
    await mailer().sendMail({
      ...letter,
      replyTo: "help@acme.com",
      html: '<img src="cid:logo@acme">',
      attachments: [
        { filename: "bill.pdf", content: Buffer.from("a bill") },
        { filename: "logo.png", content: Buffer.from("a logo"), cid: "logo@acme" },
      ],
    });
    const [mail] = sent;
    expect(mail?.replyTo).toBe("help@acme.com");
    expect(mail?.html).toContain("cid:logo@acme");
    const bill = mail?.attachments.find(({ filename }) => filename === "bill.pdf");
    expect(Buffer.from(bill?.contentBase64 ?? "", "base64").toString()).toBe("a bill");
    expect(bill?.contentId).toBeUndefined();
    expect(mail?.attachments.find(({ filename }) => filename === "logo.png")?.contentId).toBe(
      "logo@acme",
    );
  });
});

describe("refusing", () => {
  test("no login without encryption", async () => {
    expect((await refusal(mailer({ tls: false }).sendMail(letter))).code).toBeGreaterThanOrEqual(
      500,
    );
    expect(sent).toHaveLength(0);
  });

  test("a wrong login is final, one we couldn't check isn't", async () => {
    expect((await refusal(mailer({ pass: "wrong" }).sendMail(letter))).code).toBe(535);
    expect((await refusal(mailer({ user: "down" }).sendMail(letter))).code).toBe(454);
  });

  test("the dashboard's reason reaches the sender", async () => {
    answer = () => Response.json({ error: { message: "Verify this\r\ndomain" } }, { status: 409 });
    const { code, message } = await refusal(mailer().sendMail(letter));
    expect(code).toBe(550);
    expect(message).toContain("Verify this domain");
  });

  test("our own trouble is temporary and says nothing about the inside", async () => {
    answer = () => Response.json({ error: { message: "db-host refused" } }, { status: 500 });
    const { code, message } = await refusal(mailer().sendMail(letter));
    expect(code).toBe(451);
    expect(message).not.toContain("db-host");
  });

  test("more than 4 MB, whether or not it's said up front", async () => {
    const attachments = [{ filename: "a.bin", content: Buffer.alloc(5 * 1024 * 1024, 1) }];
    expect((await refusal(mailer().sendMail({ ...letter, attachments }))).code).toBe(552);
    expect(sent).toHaveLength(0);
  });

  test("more than fit at once wait their turn", async () => {
    let [now, most] = [0, 0];
    slowly = async () => {
      most = Math.max(most, ++now);
      await Bun.sleep(50);
      now--;
    };
    await Promise.all(Array.from({ length: 40 }, () => mailer().sendMail(letter)));
    expect(sent).toHaveLength(40);
    expect(most).toBeLessThanOrEqual(12);
  });

  test("hanging up part way leaves room for the next", async () => {
    const hangUp = () =>
      new Promise<void>((gone, failed) => {
        const socket = tlsConnect({ port: secure.port, host: "localhost", ca: certificate.cert });
        const login = Buffer.from(`\0mlv_1\0${PASSWORD}`).toString("base64");
        const lines = [
          "EHLO test",
          `AUTH PLAIN ${login}`,
          "MAIL FROM:<hello@acme.com>",
          "RCPT TO:<ada@example.com>",
          "DATA",
        ];
        socket.on("error", failed);
        socket.on("data", (data) => {
          const code = data.toString().trim().split("\r\n").at(-1)?.slice(0, 3);
          if (code === "354") {
            socket.write("Subject: Half a mess");
            setTimeout(() => socket.destroy(), 30);
            socket.on("close", () => gone());
            return;
          }
          const line = lines.shift();
          if (line) socket.write(`${line}\r\n`);
        });
      });
    await Promise.all(Array.from({ length: 15 }, hangUp));
    await mailer().sendMail(letter);
    expect(sent).toHaveLength(1);
  });

  test("an empty message", async () => {
    expect((await refusal(mailer().sendMail({ ...letter, text: "" }))).code).toBe(550);
  });
});

describe("the certificate", () => {
  test("is replaced a month before it ends, and never used for another name", () => {
    expect(stillGood(certificate, "localhost")).toBe(true);
    expect(stillGood(certificate, "smtp.example.com")).toBe(false);
    expect(stillGood(made(20), "localhost")).toBe(false);
    expect(stillGood({ cert: "", key: "" }, "localhost")).toBe(false);
  });

  test("a new one is used without a restart", async () => {
    plain.server.updateSecureContext(certificate);
    await mailer().sendMail(letter);
    expect(sent).toHaveLength(1);
  });
});
