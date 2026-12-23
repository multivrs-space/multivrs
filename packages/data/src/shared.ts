export interface DataOptions {
  /** The API's address, on your database's API page. */
  url: string;
  /** The public key in browsers; the secret key only on your server. */
  key: string;
  /** The signed-in person's access token, asked for with every request. */
  token?: () => Promise<string | null> | string | null;
}

export class DataError extends Error {
  override name = "DataError";
  constructor(
    message: string,
    readonly status: number,
    /** Such as "forbidden" or "conflict". */
    readonly code: string,
    /** What your function's own error came with. */
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface Answer {
  data?: unknown;
  count?: number;
  next?: string | null;
  error?: { code?: string; message?: string; data?: unknown };
}

export type Steps = [name: string, value: string][];

/** One request to the API, as the signed-in person if there is one. */
export type Call = (method: string, path: string, steps: Steps, body?: unknown) => Promise<Answer>;

export function caller({ key, token, url }: DataOptions): Call {
  const base = url.replace(/\/+$/, "");
  return async (method, path, steps, body) => {
    const person = await token?.();
    const response = await fetch(
      `${base}/v1/${path}${steps.length ? `?${new URLSearchParams(steps)}` : ""}`,
      {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          "x-api-key": key,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(person ? { authorization: `Bearer ${person}` } : {}),
        },
        method,
      },
    );
    const answer = (await response.json().catch(() => null)) as Answer | null;
    if (response.ok && answer) return answer;
    throw new DataError(
      answer?.error?.message ?? `The database API answered ${response.status}`,
      response.status,
      answer?.error?.code ?? "unknown",
      answer?.error?.data,
    );
  };
}
