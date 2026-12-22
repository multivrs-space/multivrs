# Multivrs SMTP server

Lets apps that only speak SMTP send through Multivrs Mail. It takes a message on
port 587 (STARTTLS) or 465 (TLS), checks the login with the dashboard, and hands
the message to the same queue the REST API uses. It keeps no passwords and no
messages.

- Who gets a message is what the mail program asked for with `RCPT TO`, so BCC works.
- Up to 50 recipients and 4 MB a message, attachments included.
- It gets its own certificate for `SMTP_HOSTNAME` from Let's Encrypt, over port 80,
  and renews it a month before it ends. Set `SMTP_TLS_CERT` and `SMTP_TLS_KEY` to
  use your own instead.

## Run it here

```bash
SMTP_ALLOW_INSECURE_LOCAL=true SMTP_PORT=2587 bun src/index.ts
```

## Host it

Build the image from the root of the repo:

```bash
docker build -f apps/mail-smtp/Dockerfile .
```

It needs `CONTROL_PLANE_URL` and `SMTP_HOSTNAME`, a disk at `/data` for the
certificate, and its ports passed through as they are, since it does the
encryption itself: 587 to `SMTP_PORT`, 465 to `SMTP_SECURE_PORT` and 80 to
`SMTP_CHALLENGE_PORT`. The hostname has to lead there without a proxy.
