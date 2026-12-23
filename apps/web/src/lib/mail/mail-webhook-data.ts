interface Email {
  fromAddress: string;
  id: string;
  subject: string;
  toAddresses: string[];
}

type Facts = Record<string, unknown>;
const facts = (value: unknown): Facts =>
  value && typeof value === "object" ? (value as Facts) : {};
const first = (value: unknown) => facts(Array.isArray(value) ? value[0] : null);

/**
 * What a customer's webhook hears: which email, and what happened to it.
 * What the provider told us stays with us, as it names our own account.
 */
export function mailWebhookData(email: Email | null, payload: unknown) {
  const { bounce, click, reason } = facts(payload);
  const bounced = first(facts(bounce).bouncedRecipients);
  const said = {
    kind: facts(bounce).bounceType,
    link: facts(click).link,
    reason: reason ?? bounced.diagnosticCode,
    recipient: bounced.emailAddress,
  };
  return {
    ...(email && {
      emailId: email.id,
      from: email.fromAddress,
      subject: email.subject,
      to: email.toAddresses,
    }),
    ...Object.fromEntries(
      Object.entries(said).filter(([, value]) => typeof value === "string"),
    ),
  };
}
