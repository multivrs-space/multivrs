// The browser's side of passkeys. Auth deals in base64url, browsers in bytes.

type Json = Record<string, unknown>;
interface Id {
  id: string;
}
interface Asked {
  publicKey: Json & {
    challenge: string;
    user?: Json & Id;
    excludeCredentials?: (Json & Id)[];
    allowCredentials?: (Json & Id)[];
  };
}

const toBytes = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (one) => one.charCodeAt(0));

function toText(buffer: ArrayBuffer): string {
  let raw = "";
  for (const byte of new Uint8Array(buffer)) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const inBytes = (ids: (Json & Id)[] = []) => ids.map((one) => ({ ...one, id: toBytes(one.id) }));

/** A refusal in words, as the ones from Auth are. */
const problem = (message: string) => Object.assign(new Error(message), { code: "passkey" });

export const passkeysWork = () =>
  typeof window !== "undefined" &&
  typeof window.PublicKeyCredential === "function" &&
  !!navigator.credentials;

/** Whether the browser can list passkeys among its suggestions for the email box. */
export async function passkeysSuggested(): Promise<boolean> {
  if (!passkeysWork()) return false;
  return (await window.PublicKeyCredential.isConditionalMediationAvailable?.()) ?? false;
}

async function ask(task: () => Promise<Credential | null>): Promise<PublicKeyCredential | null> {
  try {
    return (await task()) as PublicKeyCredential | null;
  } catch (error) {
    const { name } = error as Error;
    // People close the browser's own prompt all the time; that isn't an error.
    if (name === "NotAllowedError" || name === "AbortError") return null;
    if (name === "InvalidStateError")
      throw problem("This device already has a passkey for your account.");
    throw problem("That passkey didn't work. Try again.");
  }
}

/** Make one for this site. Null when they closed the prompt. */
export async function makePasskey(options: unknown): Promise<Json | null> {
  const { publicKey } = options as Asked;
  const made = await ask(() =>
    navigator.credentials.create({
      publicKey: {
        ...publicKey,
        challenge: toBytes(publicKey.challenge),
        user: { ...publicKey.user, id: toBytes(publicKey.user?.id ?? "") },
        excludeCredentials: inBytes(publicKey.excludeCredentials),
      } as unknown as PublicKeyCredentialCreationOptions,
    }),
  );
  if (!made) return null;
  const response = made.response as AuthenticatorAttestationResponse;
  return {
    id: made.id,
    rawId: toText(made.rawId),
    type: made.type,
    response: {
      attestationObject: toText(response.attestationObject),
      clientDataJSON: toText(response.clientDataJSON),
    },
  };
}

/** Ask for one of this site's. Null when they closed the prompt. */
export async function askForPasskey(
  options: unknown,
  how: { signal?: AbortSignal; mediation?: CredentialMediationRequirement } = {},
): Promise<Json | null> {
  const { publicKey } = options as Asked;
  const found = await ask(() =>
    navigator.credentials.get({
      ...how,
      publicKey: {
        ...publicKey,
        challenge: toBytes(publicKey.challenge),
        allowCredentials: inBytes(publicKey.allowCredentials),
      } as unknown as PublicKeyCredentialRequestOptions,
    }),
  );
  if (!found) return null;
  const response = found.response as AuthenticatorAssertionResponse;
  return {
    id: found.id,
    rawId: toText(found.rawId),
    type: found.type,
    response: {
      authenticatorData: toText(response.authenticatorData),
      clientDataJSON: toText(response.clientDataJSON),
      signature: toText(response.signature),
      userHandle: response.userHandle ? toText(response.userHandle) : null,
    },
  };
}
