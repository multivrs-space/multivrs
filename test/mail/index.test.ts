import { describe, expect, test } from "bun:test";
import { mailComposePayload } from "../../apps/web/src/features/mail/mail-compose.client";
import { isMailView } from "../../apps/web/src/features/mail/mail-navigation";
import { resourcePayload } from "../../apps/web/src/features/mail/mail-resource-form";
import {
  dnsHostFromNameservers,
  doubledDnsName,
  hostFieldValue,
} from "../../apps/web/src/lib/mail/dns-host";
import { inboundRecipients } from "../../apps/web/src/lib/mail/inbound-recipients";
import {
  absoluteMailDnsName,
  isAuthenticatedSendingDomain,
  isMailDomainInZone,
  normalizeMailDnsValue,
  relativeMailDnsName,
} from "../../apps/web/src/lib/mail/mail-domain-dns";
import { mailWebhookData } from "../../apps/web/src/lib/mail/mail-webhook-data";
import { sanitizeMailHtml } from "../../apps/web/src/lib/mail/sanitize-html";
import {
  dnsRecordStatus,
  mapSesStatus,
  sesDomainSnapshot,
} from "../../apps/web/src/lib/mail/ses-domain-snapshot";
import {
  apiSendMailSchema,
  composeMailSchema,
  inboundMailSchema,
} from "../../apps/web/src/lib/schemas/mail-message.schemas";
import { mailProviderEventSchema } from "../../apps/web/src/lib/schemas/mail-provider.schemas";
import {
  createMailDomainSchema,
  createMailWebhookSchema,
} from "../../apps/web/src/lib/schemas/mail-resource.schemas";
import { verifyWebhook as verifyFromAuth } from "../../packages/auth/src";
import { MultivrsMail, verifyWebhook } from "../../packages/mail/src/index";

describe("Multivrs Mail boundaries", () => {
  test("apiSendMailSchema accepts both Resend-style from address and mailboxId", () => {
    // 1. Resend-style from address without mailboxId
    const resendStyle = apiSendMailSchema.parse({
      from: "Kontinue AI <reminders@kontinue.ai>",
      to: ["user@example.com"],
      subject: "Your reminder",
      html: "<p>Reminder content</p>",
    });
    expect(resendStyle.from).toBe("Kontinue AI <reminders@kontinue.ai>");
    expect(resendStyle.to).toEqual(["user@example.com"]);
    expect(resendStyle.mailboxId).toBeUndefined();

    // 2. Multivrs mailboxId style
    const mailboxStyle = apiSendMailSchema.parse({
      mailboxId: "cbd91bb6-0fb5-48eb-a047-9ec1e0b40483",
      to: ["user@example.com"],
      subject: "Hello",
      text: "Body",
    });
    expect(mailboxStyle.mailboxId).toBe("cbd91bb6-0fb5-48eb-a047-9ec1e0b40483");
  });

  test("the API takes what the packages send", async () => {
    let sent: unknown;
    const mail = new MultivrsMail({
      apiKey: "mlv_test",
      fetch: (async (_: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return Response.json({ data: { id: "1", status: "queued" } });
      }) as unknown as typeof fetch,
    });
    const picture = new Uint8Array(100_000).fill(7);
    const { error } = await mail.emails.send({
      attachments: [
        { content: "a,b\nö,2", contentType: "text/csv", filename: "a.csv" },
        { content: picture, contentId: "logo", contentType: "image/png", filename: "logo.png" },
        { content: "aGk=", encoding: "base64", filename: "hi" },
      ],
      from: "Acme <hello@acme.com>",
      replyTo: "help@acme.com",
      scheduledAt: "2027-01-01T10:00:00+01:00",
      subject: "Hi",
      text: "Hi",
      to: "Ada <Ada@Example.com>",
    });
    expect(error).toBeNull();
    const taken = apiSendMailSchema.parse(sent);
    expect(taken).toMatchObject({
      bcc: [],
      replyTo: "help@acme.com",
      scheduledAt: "2027-01-01T09:00:00.000Z",
      to: ["ada@example.com"],
    });
    expect(taken.attachments.map(({ contentType, size }) => [contentType, size])).toEqual([
      ["text/csv", 8],
      ["image/png", 100_000],
      ["application/octet-stream", 2],
    ]);
    expect(Buffer.from(taken.attachments[0]?.contentBase64 ?? "", "base64").toString()).toBe(
      "a,b\nö,2",
    );
    const empty = { content: "", filename: "a" };
    const plain = { from: "a@acme.com", subject: "Hi", text: "Hi", to: "b@acme.com" };
    expect(apiSendMailSchema.safeParse({ ...plain, attachments: [empty] }).success).toBe(false);
    expect(apiSendMailSchema.safeParse({ ...plain, to: [] }).success).toBe(false);
    expect(apiSendMailSchema.safeParse({ ...plain, replyTo: ["a@a.co", "b@b.co"] }).success).toBe(
      false,
    );
  });

  test("a webhook says which email, and nothing about who carries it", () => {
    const email = { fromAddress: "a@acme.com", id: "1", subject: "Hi", toAddresses: ["b@b.co"] };
    const mail = { sendingAccountId: "123456789012", sourceArn: "arn:aws:ses:x" };
    const about = { emailId: "1", from: "a@acme.com", subject: "Hi", to: ["b@b.co"] };
    expect(
      mailWebhookData(email, {
        bounce: {
          bouncedRecipients: [{ diagnosticCode: "550 no such user", emailAddress: "b@b.co" }],
          bounceType: "Permanent",
        },
        mail,
      }),
    ).toEqual({ ...about, kind: "Permanent", reason: "550 no such user", recipient: "b@b.co" });
    expect(mailWebhookData(email, { click: { link: "https://acme.com" }, mail })).toEqual({
      ...about,
      link: "https://acme.com",
    });
    expect(mailWebhookData(email, { provider: "ses" })).toEqual(about);
    expect(mailWebhookData(null, null)).toEqual({});
  });

  test("a webhook is checked by any Multivrs package, and by the older way", async () => {
    process.env.MAIL_WEBHOOK_MASTER_KEY = "test";
    const { mailWebhookHeaders, mailWebhookSecret } = await import(
      "../../apps/web/src/lib/mail/mail-webhook-secret"
    );
    const secret = mailWebhookSecret("endpoint");
    const body = JSON.stringify({ data: { emailId: "1" }, id: "e1", type: "email.bounced" });
    const now = String(Math.floor(Date.now() / 1000));
    const headers = mailWebhookHeaders("endpoint", "e1", now, body);
    const request = new Request("https://acme.com", { body, headers, method: "POST" });
    expect(await verifyWebhook(request, { secret })).toMatchObject({
      id: "e1",
      type: "email.bounced",
    });
    expect((await verifyFromAuth({ body, headers }, { secret })).id).toBe("e1");
    const older = `whsec_${secret.slice(6).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
    expect(headers["x-multivrs-signature"]).toBe(
      new Bun.CryptoHasher("sha256", older).update(`${now}.${body}`).digest("hex"),
    );
    expect(await verifyWebhook({ body, headers }, { secret: older })).toMatchObject({ id: "e1" });
    const old = mailWebhookHeaders("endpoint", "e1", String(Number(now) - 600), body);
    expect(verifyWebhook({ body, headers: old }, { secret })).rejects.toThrow("old");
    expect(verifyWebhook({ body: `${body} `, headers }, { secret })).rejects.toThrow();
  });

  test("normalizes compose recipients and requires a body", () => {
    const parsed = composeMailSchema.parse({
      mailboxId: "cbd91bb6-0fb5-48eb-a047-9ec1e0b40483",
      to: ["Person@Example.COM"],
      subject: "Hello",
      text: "Message",
    });
    expect(parsed.to).toEqual(["person@example.com"]);
    expect(composeMailSchema.safeParse({ ...parsed, text: undefined }).success).toBe(false);
  });

  test("enforces Resend's 50-recipient limit across To, CC, and BCC", () => {
    const recipients = Array.from({ length: 51 }, (_, index) => `person-${index}@example.com`);
    expect(
      composeMailSchema.safeParse({
        mailboxId: "cbd91bb6-0fb5-48eb-a047-9ec1e0b40483",
        to: recipients.slice(0, 25),
        cc: recipients.slice(25),
        subject: "Too many recipients",
        text: "Message",
      }).success,
    ).toBe(false);
  });

  test("requires HTTPS webhook endpoints", () => {
    expect(
      createMailWebhookSchema.safeParse({ url: "http://example.com/hook", events: ["email.sent"] })
        .success,
    ).toBe(false);
    expect(
      createMailWebhookSchema.safeParse({ url: "https://example.com/hook", events: ["email.sent"] })
        .success,
    ).toBe(true);
  });

  test("validates normalized provider and inbound events", () => {
    expect(
      mailProviderEventSchema.parse({
        providerEventId: "evt_1",
        providerMessageId: "msg_1",
        type: "delivered",
      }).type,
    ).toBe("delivered");
    expect(
      inboundMailSchema.safeParse({
        providerEventId: "evt_1",
        mailbox: "support@example.com",
        messageId: "<one@example.com>",
        from: "person@example.com",
        to: ["support@example.com"],
      }).success,
    ).toBe(true);
  });

  test("serializes scheduled compose form values to ISO", () => {
    const form = new FormData();
    form.set("mailboxId", "cbd91bb6-0fb5-48eb-a047-9ec1e0b40483");
    form.set("to", "one@example.com, two@example.com");
    form.set("subject", "Scheduled");
    form.set("text", "Message");
    form.set("scheduledAt", "2026-07-27T15:00");
    const payload = mailComposePayload(form);
    expect(payload.to).toHaveLength(2);
    expect(payload.scheduledAt).toContain("2026-07-27T");
  });

  test("accepts safe attachments and recognizes URL-backed mail views", () => {
    const parsed = composeMailSchema.parse({
      mailboxId: "cbd91bb6-0fb5-48eb-a047-9ec1e0b40483",
      to: ["person@example.com"],
      subject: "Files",
      html: "<p>Attached</p>",
      attachments: [
        {
          filename: "brief.pdf",
          contentType: "application/pdf",
          contentBase64: "cGRm",
          size: 3,
        },
      ],
    });
    expect(parsed.attachments[0]?.filename).toBe("brief.pdf");
    expect(isMailView("domains")).toBe(true);
    expect(isMailView("unknown")).toBe(false);
  });

  test("normalizes sending domains and rejects non-hostname input", () => {
    expect(
      createMailDomainSchema.parse({
        domain: "https://MAIL.Example.com/path",
        kind: "sending",
      }).domain,
    ).toBe("mail.example.com");
    expect(
      createMailDomainSchema.safeParse({
        domain: "not a domain",
        kind: "sending",
      }).success,
    ).toBe(false);

    const form = new FormData();
    form.set("domain", "example.com");
    expect(resourcePayload("domains", form)).toEqual({
      domain: "example.com",
      kind: "sending",
    });
  });

  test("reads the DNS host from nameservers and writes Host values for it", () => {
    expect(dnsHostFromNameservers(["dns1.registrar-servers.com."])?.name).toBe("Namecheap");
    expect(dnsHostFromNameservers(["NS-1.AWSDNS-12.ORG", "x.example"])?.id).toBe("route53");
    expect(dnsHostFromNameservers(["kate.ns.cloudflare.com"])?.acceptsFullName).toBe(true);
    expect(dnsHostFromNameservers(["ns1.unknown-host.net"])).toBeNull();

    expect(hostFieldValue("thbabs.com", "thbabs.com")).toBe("@");
    expect(hostFieldValue("thbabs.com", "bounces.thbabs.com.")).toBe("bounces");
    expect(hostFieldValue("example.com", "abc._domainkey.mail.example.com")).toBe(
      "abc._domainkey.mail",
    );
    expect(hostFieldValue("example.com", "other.test")).toBe("other.test");
    expect(doubledDnsName("thbabs.com", "bounces.thbabs.com")).toBe(
      "bounces.thbabs.com.thbabs.com",
    );
  });

  test("maps delivery-provider DNS records into external and managed zones", () => {
    expect(absoluteMailDnsName("mail.example.com", "multivrs")).toBe("multivrs.mail.example.com");
    expect(relativeMailDnsName("example.com", "multivrs.mail.example.com")).toBe("multivrs.mail");
    expect(isMailDomainInZone("mail.example.com", "example.com")).toBe(true);
    expect(isMailDomainInZone("example.net", "example.com")).toBe(false);
    expect(normalizeMailDnsValue('"v=spf1 include:amazonses.com ~all"')).toBe(
      "v=spf1 include:amazonses.com ~all",
    );
    expect(() => relativeMailDnsName("example.com", "outside.test")).toThrow(
      "outside the managed DNS zone",
    );
    expect(
      isAuthenticatedSendingDomain({
        provider: "ses",
        providerDomainId: "domain_123",
        status: "verified",
      }),
    ).toBe(true);
    expect(
      isAuthenticatedSendingDomain({
        provider: "resend",
        providerDomainId: "domain_123",
        status: "verified",
      }),
    ).toBe(false);
    expect(
      isAuthenticatedSendingDomain({
        provider: null,
        providerDomainId: null,
        status: "verified",
      }),
    ).toBe(false);
  });

  test("reads DKIM and MAIL FROM statuses from SES separately", () => {
    const snapshot = sesDomainSnapshot("example.com", "us-east-1", {
      DkimAttributes: { Status: "FAILED", Tokens: ["abc", "def", "ghi"] },
      MailFromAttributes: { MailFromDomainStatus: "SUCCESS" },
    });
    expect(snapshot).toMatchObject({
      status: "failed",
      dkimStatus: "failed",
      mailFromStatus: "verified",
    });
    const byPurpose = Object.fromEntries(snapshot.records.map((r) => [r.purpose, r]));
    expect(byPurpose["dkim-1"]).toMatchObject({
      name: "abc._domainkey.example.com",
      value: "abc.dkim.amazonses.com",
      status: "failed",
    });
    expect(byPurpose.mx).toMatchObject({
      name: "bounces.example.com",
      value: "feedback-smtp.us-east-1.amazonses.com",
      status: "verified",
    });
    expect(byPurpose.inbound).toMatchObject({
      name: "example.com",
      type: "MX",
      priority: 10,
      value: "inbound-smtp.us-east-1.amazonaws.com",
    });
    // SES retries after a temporary failure, so it isn't shown as failed.
    expect(mapSesStatus("TEMPORARY_FAILURE")).toBe("pending");
    expect(mapSesStatus(undefined)).toBe("pending");
  });

  test("a record in public DNS shows as found until SES confirms it", () => {
    expect(dnsRecordStatus({ purpose: "dkim-1", status: "failed" }, true)).toBe("found");
    expect(dnsRecordStatus({ purpose: "dkim-1", status: "pending" }, false)).toBe("missing");
    expect(dnsRecordStatus({ purpose: "mx", status: "verified" }, false)).toBe("verified");
    expect(dnsRecordStatus({ purpose: "spf", status: "pending" }, true)).toBe("verified");
    expect(dnsRecordStatus({ purpose: "dmarc", status: "pending" }, false)).toBe("missing");
    expect(dnsRecordStatus({ purpose: "inbound", status: "pending" }, true)).toBe("verified");
  });

  test("links in received mail open in a new tab, never inside Multivrs", () => {
    const html = sanitizeMailHtml('<a href="https://example.com">Open</a>') ?? "";
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test("routes received mail by the envelope, so CC and BCC reach their mailboxes", () => {
    const headers = ["someone@gmail.com", "Team <Team@Acme.com>"];
    // CC: the To line names someone else first.
    expect(
      inboundRecipients(
        { receipt: { recipients: ["Team@acme.com"] }, mail: { destination: headers } },
        headers,
      ),
    ).toEqual(["team@acme.com"]);
    // BCC: the address is on the envelope only.
    expect(
      inboundRecipients(
        {
          receipt: { recipients: ["hidden@acme.com"] },
          mail: { destination: ["someone@gmail.com"] },
        },
        ["someone@gmail.com"],
      ),
    ).toEqual(["hidden@acme.com"]);
    // Two mailboxes, listed once each.
    expect(
      inboundRecipients(
        { receipt: { recipients: ["a@acme.com", "b@acme.com", "A@acme.com"] }, mail: {} },
        [],
      ),
    ).toEqual(["a@acme.com", "b@acme.com"]);
    // No envelope at all: fall back to the headers.
    expect(inboundRecipients({ mail: {} }, headers)).toEqual([
      "someone@gmail.com",
      "team@acme.com",
    ]);
  });

  test("MultivrsMail SDK formats requests and parses responses identically to Resend", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = null;

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = url.toString();
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedBody = JSON.parse(init?.body as string);
      return new Response(JSON.stringify({ id: "msg_abc123", status: "queued" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const mail = new MultivrsMail({
      apiKey: "mlv_live_test_key_123",
      baseUrl: "https://api.multivrs.space",
      fetch: mockFetch,
    });

    const { data, error } = await mail.emails.send({
      from: "Kontinue AI <reminders@kontinue.ai>",
      to: "user@example.com",
      subject: "Your reminder",
      html: "<p>Hello</p>",
    });

    expect(error).toBeNull();
    expect(data).toEqual({ id: "msg_abc123", status: "queued" });
    expect(capturedUrl).toBe("https://api.multivrs.space/api/v1/mail/send");
    expect(capturedHeaders["Authorization"]).toBe("Bearer mlv_live_test_key_123");
    expect(capturedBody.from).toBe("Kontinue AI <reminders@kontinue.ai>");
    expect(capturedBody.to).toEqual(["user@example.com"]);
    expect(capturedBody.subject).toBe("Your reminder");
  });
});
