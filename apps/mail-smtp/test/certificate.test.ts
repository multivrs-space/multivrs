import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import acme from "acme-client";
import { Certificates } from "../src/certificate";
import { smtpConfig } from "../src/config";

/**
 * A stand-in certificate authority: the same conversation as the real one,
 * signing with a key made here. It hands out nothing until it has read the
 * answer from the challenge port, as the real one does on port 80.
 */
const dir = mkdtempSync(join(tmpdir(), "smtp-ca-"));
const file = (name: string) => join(dir, name);
const openssl = (args: string) =>
  execFileSync("openssl", args.split(" "), { cwd: dir, stdio: "ignore" });
openssl("req -x509 -newkey rsa:2048 -nodes -subj /CN=ca -days 90 -keyout ca.key -out ca.crt");

let days = 90;
let orders = 0;
let proven = false;
let done = false;
const challengePort = 18_080 + Math.floor(Math.random() * 1000);

const authority = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname, origin } = new URL(request.url);
    const reply = (body: unknown, status = 200, location = "") =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: {
          "content-type": "application/json",
          "replay-nonce": crypto.randomUUID().replaceAll("-", ""),
          ...(location ? { location: origin + location } : {}),
        },
      });
    const order = () => ({
      status: done ? "valid" : proven ? "ready" : "pending",
      identifiers: [{ type: "dns", value: "localhost" }],
      authorizations: [`${origin}/authz`],
      finalize: `${origin}/finalize`,
      ...(done ? { certificate: `${origin}/cert` } : {}),
    });
    const challenge = () => ({
      type: "http-01",
      url: `${origin}/challenge`,
      token: "the-token",
      status: proven ? "valid" : "pending",
    });
    switch (pathname) {
      case "/directory":
        return reply({
          newNonce: `${origin}/nonce`,
          newAccount: `${origin}/account`,
          newOrder: `${origin}/order`,
        });
      case "/account":
        return reply({ status: "valid" }, 201, "/account/1");
      case "/order":
        orders++;
        proven = done = false;
        return reply(order(), 201, "/order/1");
      case "/authz":
        return reply({
          identifier: { type: "dns", value: "localhost" },
          status: proven ? "valid" : "pending",
          challenges: [challenge()],
        });
      case "/challenge": {
        const url = `http://localhost:${challengePort}/.well-known/acme-challenge/the-token`;
        proven = (await (await fetch(url)).text()).startsWith("the-token.");
        return reply(challenge());
      }
      case "/finalize": {
        const { payload } = (await request.json()) as { payload: string };
        const { csr } = JSON.parse(Buffer.from(payload, "base64url").toString());
        writeFileSync(file("csr.der"), Buffer.from(csr, "base64url"));
        writeFileSync(file("ext"), "subjectAltName=DNS:localhost");
        openssl("req -inform DER -in csr.der -out csr.pem");
        openssl(
          `x509 -req -in csr.pem -CA ca.crt -CAkey ca.key -CAcreateserial -days ${days} -extfile ext -out made.crt`,
        );
        done = true;
        return reply(order(), 200, "/order/1");
      }
      case "/cert":
        return reply(await Bun.file(file("made.crt")).text());
      default:
        return reply(pathname.startsWith("/order") ? order() : {});
    }
  },
});

acme.axios.defaults.acmeSettings.httpChallengePort = challengePort;
const certificates = new Certificates(
  smtpConfig({
    SMTP_HOSTNAME: "localhost",
    SMTP_DATA_DIR: file("data"),
    SMTP_CHALLENGE_PORT: String(challengePort),
    SMTP_ACME_DIRECTORY: `${authority.url.origin}/directory`,
  }),
);
const listener = certificates.listen();
afterAll(async () => {
  listener.close();
  await authority.stop(true);
  rmSync(dir, { recursive: true });
});

test("asks for one, keeps it, and asks again only near its end", async () => {
  days = 20;
  expect((await certificates.current()).isNew).toBe(true);
  days = 90;
  const second = await certificates.current();
  expect(second.isNew).toBe(true);
  const third = await certificates.current();
  expect(third.isNew).toBe(false);
  expect(third.certificate).toEqual(second.certificate);
  expect(orders).toBe(2);
}, 40_000);

test("answers nothing but the check it is in the middle of", async () => {
  const url = `http://localhost:${challengePort}`;
  expect((await fetch(`${url}/.well-known/acme-challenge/the-token`)).status).toBe(404);
  expect((await fetch(url)).status).toBe(404);
});
