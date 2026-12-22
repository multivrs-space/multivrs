import { RejectedMail, type Submission } from "./message";

const TIMEOUT = 25_000;

function post(url: string, password: string, body: unknown) {
  return fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${password}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
}

/** Whether the login is good. Throws when we couldn't find out. */
export async function authorize(controlPlaneUrl: string, username: string, password: string) {
  const response = await post(`${controlPlaneUrl}/api/v1/mail/smtp/auth`, password, { username });
  if (response.ok) return true;
  if (response.status < 500 && response.status !== 429) return false;
  throw new Error(`Login check answered ${response.status}`);
}

export async function submitMail(controlPlaneUrl: string, password: string, mail: Submission) {
  const response = await post(`${controlPlaneUrl}/api/v1/mail/smtp/send`, password, mail);
  if (response.ok) return;
  if (response.status === 413) throw new RejectedMail("The message is too large", 552);
  if (response.status >= 500 || response.status === 429) {
    // The mail program keeps it and tries again.
    throw new Error(`Sending answered ${response.status}`);
  }
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  // One line: a line break would end the reply early.
  const reason = body?.error?.message?.replace(/\s+/g, " ").slice(0, 300);
  throw new RejectedMail(reason || "The message was refused");
}
