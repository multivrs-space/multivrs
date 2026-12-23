// Between Express and the web's own Request and Response.

import type { Request as ExpressRequest, Response as ExpressResponse } from "express";

/**
 * An Express request as a web Request. The body goes
 * separately: a parser may have read it already.
 */
export function toWebRequest(req: ExpressRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const one of value) headers.append(name, one);
    else if (value !== undefined) headers.set(name, value);
  }
  // req.protocol honours "trust proxy"; the forwarded header then agrees.
  headers.set("x-forwarded-proto", req.protocol);
  const host = req.get("host") ?? "localhost";
  return new Request(`${req.protocol}://${host}${req.originalUrl}`, {
    method: req.method,
    headers,
  });
}

/** The body, whether or not express.json() ran first. Undefined when there is none. */
export async function bodyOf(req: ExpressRequest): Promise<unknown> {
  if (req.method !== "POST" || !req.is("application/json")) return undefined;
  if (req.readableEnded) return req.body;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 16_384) return "";
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function send(res: ExpressResponse, response: Response) {
  res.status(response.status);
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") res.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader("set-cookie", cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
}
