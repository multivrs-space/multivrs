# @multivrs/mail

Send email from any JavaScript server with [Multivrs Mail](https://multivrs.space/docs/mail).

```bash
bun add @multivrs/mail
```

```ts
import { MultivrsMail } from "@multivrs/mail";

const mail = new MultivrsMail(); // reads MULTIVRS_API_KEY

const { data, error } = await mail.emails.send({
  from: "Acme <hello@yourdomain.com>",
  to: "ada@example.com",
  subject: "Welcome",
  html: "<p>Glad you're here.</p>",
});
```

`cc`, `bcc`, `replyTo`, `scheduledAt` and `attachments` work too:

```ts
await mail.emails.send({
  from: "Acme <billing@yourdomain.com>",
  to: "ada@example.com",
  subject: "Your invoice",
  text: "It's attached.",
  attachments: [{ filename: "invoice.pdf", content: bytes, contentType: "application/pdf" }],
});
```

Your framework's own package has it too, such as `@multivrs/nextjs/mail` and `@multivrs/swift-rust/mail`.
