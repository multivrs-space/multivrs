import { afterEach, describe, expect, test } from "bun:test";
import { askForPasskey, makePasskey, passkeysWork } from "../src/passkeys";

const bytes = (...them: number[]) => new Uint8Array(them).buffer;
let asked: { publicKey: { challenge: Uint8Array; user?: { id: Uint8Array } } } | undefined;

function device(answer: () => unknown) {
  const reply = async (options: never) => {
    asked = options;
    return answer();
  };
  Object.assign(globalThis, { window: { PublicKeyCredential: class {} } });
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { create: reply, get: reply },
  });
}
const failing = (name: string) => () => {
  throw Object.assign(new Error("in the browser's words"), { name });
};

describe("passkeys in the browser", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(navigator, "credentials");
  });

  test("only where the browser has them", () => {
    expect(passkeysWork()).toBe(false);
    device(() => null);
    expect(passkeysWork()).toBe(true);
  });

  test("goes between base64url and bytes", async () => {
    device(() => ({
      id: "-_8",
      rawId: bytes(251, 255),
      type: "public-key",
      response: { attestationObject: bytes(1), clientDataJSON: bytes(2, 3) },
    }));
    const options = { publicKey: { challenge: "-_8", user: { id: "AQ" } } };
    expect(await makePasskey(options)).toEqual({
      id: "-_8",
      rawId: "-_8",
      type: "public-key",
      response: { attestationObject: "AQ", clientDataJSON: "AgM" },
    });
    expect([...(asked?.publicKey.challenge ?? [])]).toEqual([251, 255]);
    expect([...(asked?.publicKey.user?.id ?? [])]).toEqual([1]);
  });

  test("closing the prompt isn't an error, and the rest are in our words", async () => {
    const options = { publicKey: { challenge: "AA" } };
    device(failing("NotAllowedError"));
    expect(await askForPasskey(options)).toBeNull();
    device(failing("InvalidStateError"));
    expect(makePasskey(options)).rejects.toThrow("already has a passkey");
    device(failing("SecurityError"));
    expect(askForPasskey(options)).rejects.toThrow("didn't work");
  });
});
