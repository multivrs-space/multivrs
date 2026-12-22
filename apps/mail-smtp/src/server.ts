import { simpleParser } from "mailparser";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import type { Certificate, SmtpConfig } from "./config";
import { authorize, submitMail } from "./control-plane";
import { RejectedMail, toSubmission } from "./message";
import { Turns } from "./turns";

/** What one request to the control plane can carry, attachments included. */
export const MAX_SIZE = 4 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
/** Messages held in memory at once, on every port together. */
const MAX_AT_ONCE = 12;
/** Mail programs give an answer longer than this. */
const LONGEST_WAIT = 60_000;
const turns = new Turns(MAX_AT_ONCE, LONGEST_WAIT);

function reply(message: string, responseCode: number) {
  return Object.assign(new Error(message), { responseCode });
}

const log = (what: string, error: unknown) =>
  process.stderr.write(`${what}: ${error instanceof Error ? error.message : String(error)}\n`);

/** One listener; `secure` is encrypted from the start, for port 465. */
export function smtpServer(config: SmtpConfig, certificate: Certificate | null, secure: boolean) {
  const passwords = new WeakMap<object, string>();
  // By connection, so one that hangs up part way gives its turn back.
  const hangUps = new Map<string, () => void>();
  const plain = config.allowInsecureLocal && !certificate;
  const options: SMTPServerOptions = {
    ...(certificate ?? {}),
    name: config.hostname,
    banner: "Multivrs Mail",
    secure,
    minVersion: "TLSv1.2",
    disabledCommands: plain ? ["STARTTLS"] : [],
    authMethods: ["PLAIN", "LOGIN"],
    authOptional: false,
    allowInsecureAuth: plain,
    disableReverseLookup: true,
    maxClients: 500,
    size: MAX_SIZE,
    async onAuth(auth, session, callback) {
      if (!auth.username || !auth.password) {
        callback(reply("A username and password are required", 535));
        return;
      }
      try {
        if (!(await authorize(config.controlPlaneUrl, auth.username, auth.password))) {
          callback(reply("That username or password isn't right", 535));
          return;
        }
        passwords.set(session, auth.password);
        callback(null, { user: auth.username });
      } catch (error) {
        log("Login not checked", error);
        callback(reply("Signing in isn't working right now, try again shortly", 454));
      }
    },
    onRcptTo(_address, session, callback) {
      if (session.envelope.rcptTo.length >= MAX_RECIPIENTS) {
        callback(reply(`One message can go to ${MAX_RECIPIENTS} people at most`, 452));
        return;
      }
      callback();
    },
    onClose(session) {
      hangUps.get(session.id)?.();
    },
    async onData(stream, session, callback) {
      const gone = new Promise<never>((_, hangUp) => {
        hangUps.set(session.id, () => hangUp(new Error("The connection closed part way")));
      });
      // Nothing is read while it waits, so waiting takes no memory.
      const isTurn = await turns.take(gone.catch(() => undefined));
      if (!isTurn) {
        hangUps.delete(session.id);
        stream.on("end", () => callback(reply("Too busy right now, try again shortly", 451)));
        stream.resume();
        return;
      }
      try {
        const reading = simpleParser(stream, { skipHtmlToText: true, skipImageLinks: true });
        // It may still fail after the connection did, with nobody listening.
        reading.catch(() => undefined);
        const mail = await Promise.race([reading, gone]);
        if (stream.sizeExceeded) throw new RejectedMail("The message is larger than 4 MB", 552);
        const password = passwords.get(session);
        if (!password) throw new RejectedMail("Sign in first", 530);
        const recipients = session.envelope.rcptTo.map(({ address }) => address);
        await submitMail(config.controlPlaneUrl, password, toSubmission(mail, recipients));
        callback();
      } catch (error) {
        if (error instanceof RejectedMail) {
          callback(error);
          return;
        }
        log("Message not sent on", error);
        callback(reply("Sending isn't working right now, try again shortly", 451));
      } finally {
        hangUps.delete(session.id);
        turns.done();
      }
    },
  };
  const server = new SMTPServer(options);
  // Mostly scanners hanging up part way.
  server.on("error", (error) => log("Connection ended", error));
  return server;
}
