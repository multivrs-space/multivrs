import { Certificates } from "./certificate";
import { type Certificate, smtpConfig } from "./config";
import { smtpServer } from "./server";

const CHECK_EVERY = 12 * 60 * 60 * 1000;
const FIRST_RETRY = 60 * 1000;
const LONGEST_RETRY = 60 * 60 * 1000;

const config = smtpConfig();
const say = (line: string) => process.stdout.write(`${line}\n`);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const servers: ReturnType<typeof smtpServer>[] = [];
function listen(certificate: Certificate | null) {
  const open = (port: number, secure: boolean) => {
    const server = smtpServer(config, certificate, secure);
    server.listen(port, () => say(`Multivrs SMTP listening on ${port}`));
    servers.push(server);
  };
  open(config.port, false);
  if (config.securePort && certificate) open(config.securePort, true);
}

async function withOwnCertificate() {
  const certificates = new Certificates(config);
  certificates.listen();
  const saved = await certificates.saved();
  if (saved) listen(saved);
  let retry = FIRST_RETRY;
  for (;;) {
    try {
      const { certificate, isNew } = await certificates.current();
      if (!servers.length) listen(certificate);
      else if (isNew) for (const server of servers) server.updateSecureContext(certificate);
      if (isNew) say(`New certificate for ${config.hostname}`);
      retry = FIRST_RETRY;
      await wait(CHECK_EVERY);
    } catch (error) {
      // Ask less and less often: the authority limits failed tries.
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`No certificate yet, next try in ${retry / 60_000} min: ${reason}\n`);
      await wait(retry);
      retry = Math.min(retry * 2, LONGEST_RETRY);
    }
  }
}

if (config.certificate || config.allowInsecureLocal) listen(config.certificate);
else void withOwnCertificate();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    let open = servers.length;
    if (!open) process.exit(0);
    for (const server of servers) server.close(() => --open || process.exit(0));
    setTimeout(() => process.exit(0), 20_000).unref();
  });
}
