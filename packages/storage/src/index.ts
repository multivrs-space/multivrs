/** Files for your server. Never import this in the browser: it holds your key. */
import { createTicket, ticketAllows } from "./ticket";

export interface StorageOptions {
  /** Your project key. Read from MULTIVRS_PROJECT_KEY when left out. */
  projectKey?: string;
  /** Where Multivrs is. Only for testing. */
  apiUrl?: string;
}

export type Visibility = "public" | "private";

export interface StoredFile {
  pathname: string;
  size: number;
  contentType: string;
  visibility: Visibility;
  updatedAt: string;
}

export interface PutOptions {
  contentType?: string;
  /** Public files open for anyone with the address. Public when left out. */
  visibility?: Visibility;
  /** Replace a file already at that path. Refused when left out. */
  overwrite?: boolean;
}

export interface FileUrl {
  url: string;
  /** Null for an address that keeps working. */
  expiresAt: string | null;
}

export interface UploadRequest {
  /** The path the browser asked for. Don't trust it: return your own. */
  pathname: string;
  contentType: string;
  size: number;
  request: Request;
}

/**
 * What your route was given: the request, or the object your framework puts it
 * in. `body` is there when the framework has read it already.
 */
export type UploadFrom = Request | { request: Request; body?: unknown };

export interface AllowedUpload extends Omit<PutOptions, "contentType"> {
  pathname: string;
}

export class StorageError extends Error {
  override name = "StorageError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface PreparedUpload {
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}

export interface Storage {
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    files: StoredFile[];
    cursor: string | null;
  }>;
  /** Save a file from your server. */
  put(
    pathname: string,
    body: Blob | ArrayBuffer | Uint8Array | string,
    options?: PutOptions,
  ): Promise<StoredFile>;
  /** An address for a file. A private one's stops working after `expiresIn` seconds. */
  url(pathname: string, options?: { expiresIn?: number }): Promise<FileUrl>;
  /** Delete files. Returns how many there were. */
  delete(pathnames: string | string[]): Promise<number>;
  /**
   * Answer uploads from the browser, as the POST of a route in your app.
   * `allow` decides who may upload what, and where it goes; throw to refuse.
   * Its second argument is what your route was given.
   */
  handleUpload<From extends UploadFrom>(
    allow: (upload: UploadRequest, from: From) => Promise<AllowedUpload> | AllowedUpload,
  ): (from: From) => Promise<Response>;
}

export function createStorage(options: StorageOptions = {}): Storage {
  const apiUrl = (
    options.apiUrl ??
    process.env.MULTIVRS_API_URL ??
    "https://multivrs.space"
  ).replace(/\/+$/, "");

  function key(): string {
    const projectKey = options.projectKey ?? process.env.MULTIVRS_PROJECT_KEY;
    if (!projectKey) throw new StorageError("Set MULTIVRS_PROJECT_KEY to your project key", 401);
    return projectKey;
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${apiUrl}/api/v1/storage/files${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${key()}`, "content-type": "application/json" },
      method,
    });
    const answer = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string; details?: { message?: string }[] } })
      | null;
    if (response.ok && answer) return answer;
    throw new StorageError(
      // What was wrong in the request, when that was it.
      answer?.error?.details?.[0]?.message ??
        answer?.error?.message ??
        `File storage answered ${response.status}`,
      response.status,
    );
  }

  const prepare = (upload: AllowedUpload & { contentType?: string; size: number }) =>
    call<PreparedUpload>("POST", "", upload);
  const complete = (pathname: string) => call<StoredFile>("POST", "/complete", { pathname });

  return {
    list({ cursor, limit, prefix } = {}) {
      const query = new URLSearchParams();
      if (prefix) query.set("prefix", prefix);
      if (cursor) query.set("cursor", cursor);
      if (limit) query.set("limit", String(limit));
      return call("GET", query.size ? `?${query}` : "");
    },
    async put(pathname, body, { contentType, ...rest } = {}) {
      const blob = body instanceof Blob ? body : new Blob([body as BlobPart]);
      const type = contentType || blob.type || undefined;
      const prepared = await prepare({ ...rest, contentType: type, pathname, size: blob.size });
      const sent = await fetch(prepared.uploadUrl, {
        // Without the type of its own, which could differ from the agreed one.
        body: await blob.arrayBuffer(),
        headers: prepared.headers,
        method: "PUT",
      });
      if (!sent.ok) throw new StorageError("The file couldn't be sent", sent.status);
      return complete(pathname);
    },
    url: (pathname, { expiresIn } = {}) => call("POST", "/url", { expiresIn, pathname }),
    async delete(pathnames) {
      const list = Array.isArray(pathnames) ? pathnames : [pathnames];
      if (!list.length) return 0;
      return (await call<{ deleted: number }>("DELETE", "", { pathnames: list })).deleted;
    },
    handleUpload(allow) {
      return async (from) => {
        try {
          const request = from instanceof Request ? from : from.request;
          const body = await bodyOf(from, request);
          if (typeof body.ticket === "string") {
            // The ticket says which upload this is, so nobody can ask about
            // a file they didn't send.
            const pathname = await ticketAllows(body.ticket, key());
            if (!pathname) throw new StorageError("That upload ran out", 403);
            return Response.json(await complete(pathname));
          }
          const size = Number(body.size);
          const contentType = String(body.contentType || "application/octet-stream");
          const allowed = await allow(
            { contentType, pathname: String(body.pathname ?? ""), request, size },
            from,
          );
          const prepared = await prepare({ ...allowed, contentType, size });
          return Response.json({
            headers: prepared.headers,
            ticket: await createTicket(allowed.pathname, prepared.expiresIn * 2, key()),
            uploadUrl: prepared.uploadUrl,
          });
        } catch (error) {
          const status = error instanceof StorageError ? error.status : 403;
          const message = error instanceof Error ? error.message : "That upload isn't allowed";
          return Response.json({ error: message }, { status });
        }
      };
    },
  };
}

async function bodyOf(from: UploadFrom, request: Request): Promise<Record<string, unknown>> {
  let body = from instanceof Request ? undefined : from.body;
  // Some frameworks have read it by now, and then it can't be read again.
  if (body == null || body instanceof ReadableStream) {
    body = await request.text().catch(() => "");
  }
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = null;
    }
  }
  return (body ?? {}) as Record<string, unknown>;
}
