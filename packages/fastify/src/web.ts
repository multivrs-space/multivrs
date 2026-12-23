// Between Fastify and the web's own Request and Response.

import type { FastifyReply, FastifyRequest } from "fastify";

/** A Fastify request as a web Request. The body goes separately. */
export function toWebRequest(request: FastifyRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const one of value) headers.append(name, one);
    else if (value !== undefined) headers.set(name, value);
  }
  // Both honour trustProxy; the forwarded headers then agree.
  headers.set("x-forwarded-proto", request.protocol);
  return new Request(`${request.protocol}://${request.host || "localhost"}${request.url}`, {
    headers,
    method: request.method,
  });
}

export async function send(reply: FastifyReply, response: Response) {
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") reply.header(name, value);
  }
  for (const cookie of response.headers.getSetCookie()) reply.header("set-cookie", cookie);
  return reply.code(response.status).send(Buffer.from(await response.arrayBuffer()));
}
