import { X509Certificate } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import acme from "acme-client";
import type { Certificate, SmtpConfig } from "./config";

const DAY = 24 * 60 * 60 * 1000;
const RENEW_BEFORE = 30 * DAY;
const CHALLENGE = "/.well-known/acme-challenge/";

/** Whether it's for this name and has a while left. */
export function stillGood({ cert }: Certificate, hostname: string, now = Date.now()): boolean {
  try {
    const parsed = new X509Certificate(cert);
    return (
      parsed.checkHost(hostname) !== undefined && Date.parse(parsed.validTo) - now > RENEW_BEFORE
    );
  } catch {
    return false;
  }
}

/** The certificate customers' mail programs check, kept on the disk between starts. */
export class Certificates {
  private readonly answers = new Map<string, string>();
  private readonly file: string;
  private readonly accountFile: string;

  constructor(private readonly config: SmtpConfig) {
    this.file = join(config.dataDir, "certificate.json");
    this.accountFile = join(config.dataDir, "account.pem");
  }

  /** Answers "is this name yours?", which arrives on port 80. */
  listen() {
    return createServer((request, response) => {
      const token = request.url?.startsWith(CHALLENGE) && request.url.slice(CHALLENGE.length);
      const answer = token ? this.answers.get(token) : undefined;
      response.writeHead(answer ? 200 : 404, { "content-type": "text/plain" });
      response.end(answer ?? "Not found");
    }).listen(this.config.challengePort);
  }

  async saved(): Promise<Certificate | null> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as Certificate;
    } catch {
      return null;
    }
  }

  /** The saved one, or a new one when it's missing or near its end. */
  async current(): Promise<{ certificate: Certificate; isNew: boolean }> {
    const saved = await this.saved();
    if (saved && stillGood(saved, this.config.hostname)) {
      return { certificate: saved, isNew: false };
    }
    return { certificate: await this.request(), isNew: true };
  }

  private async accountKey() {
    try {
      return await readFile(this.accountFile);
    } catch {
      const key = await acme.crypto.createPrivateEcdsaKey();
      await writeFile(this.accountFile, key, { mode: 0o600 });
      return key;
    }
  }

  private async request(): Promise<Certificate> {
    await mkdir(this.config.dataDir, { recursive: true });
    const client = new acme.Client({
      directoryUrl: this.config.acmeDirectory ?? acme.directory.letsencrypt.production,
      accountKey: await this.accountKey(),
    });
    const [key, csr] = await acme.crypto.createCsr({ altNames: [this.config.hostname] });
    const cert = await client.auto({
      csr,
      termsOfServiceAgreed: true,
      challengePriority: ["http-01"],
      challengeCreateFn: async (_authz, challenge, answer) => {
        this.answers.set(challenge.token, answer);
      },
      challengeRemoveFn: async (_authz, challenge) => {
        this.answers.delete(challenge.token);
      },
    });
    const certificate = { cert, key: key.toString() };
    // Written beside it first, so a stop part way never leaves half a file.
    await writeFile(`${this.file}.new`, JSON.stringify(certificate), { mode: 0o600 });
    await rename(`${this.file}.new`, this.file);
    return certificate;
  }
}
