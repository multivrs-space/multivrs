import type { AddressObject, EmailAddress, ParsedMail } from "mailparser";

export interface Submission {
  from: string;
  fromName?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  attachments: {
    filename: string;
    contentType: string;
    contentBase64: string;
    size: number;
    contentId?: string;
  }[];
}

/** A message we won't take, whatever the sender tries again. */
export class RejectedMail extends Error {
  readonly responseCode: number;
  constructor(message: string, responseCode = 550) {
    super(message);
    this.responseCode = responseCode;
  }
}

function people(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  const lists = Array.isArray(value) ? value : value ? [value] : [];
  return lists.flatMap(({ value }) => value.flatMap((one) => one.group ?? [one]));
}

const normal = (address: string | undefined) => address?.trim().toLowerCase() ?? "";

/**
 * What to hand on. Who gets it is what the mail program asked for with
 * RCPT TO, never the headers alone: that's the only place BCC is named.
 */
export function toSubmission(mail: ParsedMail, recipients: string[]): Submission {
  const sender = people(mail.from)[0];
  const from = normal(sender?.address);
  if (!from) throw new RejectedMail("The message needs a From address");

  const left = new Set(recipients.map(normal).filter(Boolean));
  const take = (value: AddressObject | AddressObject[] | undefined) =>
    people(value)
      .map(({ address }) => normal(address))
      .filter((address) => left.delete(address));
  let to = take(mail.to);
  let cc = take(mail.cc);
  let bcc = [...left];
  if (!to.length) {
    [to, cc] = [cc, []];
  }
  if (!to.length) {
    // Naming one of several hidden people would show them to the others.
    if (bcc.length !== 1) {
      throw new RejectedMail("Put at least one of the recipients in To");
    }
    [to, bcc] = [bcc, []];
  }

  const html = typeof mail.html === "string" && mail.html.trim() ? mail.html : undefined;
  const text = mail.text?.trim() ? mail.text : undefined;
  if (!html && !text) throw new RejectedMail("The message is empty");

  return {
    from,
    fromName: sender?.name?.trim() || undefined,
    to,
    cc,
    bcc,
    replyTo: normal(people(mail.replyTo)[0]?.address) || undefined,
    subject: mail.subject?.trim() || "(no subject)",
    text,
    html,
    attachments: mail.attachments
      .filter(({ content }) => content.length > 0)
      .map((file, index) => ({
        filename: file.filename?.trim() || `attachment-${index + 1}`,
        contentType: file.contentType || "application/octet-stream",
        contentBase64: file.content.toString("base64"),
        size: file.content.length,
        // Only for a picture the message itself shows.
        contentId: file.cid && html?.includes(`cid:${file.cid}`) ? file.cid : undefined,
      })),
  };
}
