export interface Certificate {
  cert: string;
  key: string;
}

export interface SmtpConfig {
  /** Accept logins without encryption, for a test on this machine. */
  allowInsecureLocal: boolean;
  controlPlaneUrl: string;
  /** Encryption is asked for after connecting (STARTTLS). */
  port: number;
  /** Encrypted from the first byte. Off when null. */
  securePort: number | null;
  /** The name customers connect to, and the certificate is for. */
  hostname: string;
  /** Given by hand; otherwise one is asked for and renewed here. */
  certificate: Certificate | null;
  /** Where the certificate we asked for is kept. */
  dataDir: string;
  /** Answers the certificate authority's check, on the public port 80. */
  challengePort: number;
  /** The certificate authority. Its test one avoids the real one's limits. */
  acmeDirectory: string | null;
}

const pem = (value: string | undefined) => value?.replaceAll("\\n", "\n");

export function smtpConfig(env: Record<string, string | undefined> = process.env): SmtpConfig {
  const allowInsecureLocal = env.SMTP_ALLOW_INSECURE_LOCAL === "true";
  const cert = pem(env.SMTP_TLS_CERT);
  const key = pem(env.SMTP_TLS_KEY);
  if (!cert !== !key) throw new Error("Set both SMTP_TLS_CERT and SMTP_TLS_KEY, or neither");
  const hostname = env.SMTP_HOSTNAME ?? (allowInsecureLocal || cert ? "localhost" : undefined);
  if (!hostname) throw new Error("SMTP_HOSTNAME is required, to get a certificate for it");
  return {
    allowInsecureLocal,
    controlPlaneUrl: (env.CONTROL_PLANE_URL ?? "http://localhost:3000").replace(/\/$/, ""),
    port: Number(env.SMTP_PORT ?? 587),
    securePort: env.SMTP_SECURE_PORT ? Number(env.SMTP_SECURE_PORT) : null,
    hostname,
    certificate: cert && key ? { cert, key } : null,
    dataDir: env.SMTP_DATA_DIR ?? "/data",
    challengePort: Number(env.SMTP_CHALLENGE_PORT ?? 8080),
    acmeDirectory: env.SMTP_ACME_DIRECTORY ?? null,
  };
}
