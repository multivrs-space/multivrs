// Files from your server: list, save, link and delete, and the route that
// lets browsers upload straight to storage:
//
//   app.post("/api/upload", storage.handleUpload((upload, request) => ({ pathname: … })));

import {
  type AllowedUpload,
  createStorage as create,
  type StorageOptions,
  type UploadRequest,
  type Storage as WebStorage,
} from "@multivrs/storage";
import type { FastifyReply, FastifyRequest } from "fastify";
import { send, toWebRequest } from "./web";

export * from "@multivrs/storage";

export interface Storage extends Omit<WebStorage, "handleUpload"> {
  /**
   * Answer uploads from the browser, as the handler of a POST route.
   * `allow` decides who may upload what, and where it goes; throw to refuse.
   */
  handleUpload(
    allow: (
      upload: UploadRequest,
      request: FastifyRequest,
    ) => Promise<AllowedUpload> | AllowedUpload,
  ): (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;
}

export function createStorage(options?: StorageOptions): Storage {
  const storage = create(options);
  return {
    ...storage,
    handleUpload: (allow) => async (request, reply) => {
      const answer = storage.handleUpload((upload) => allow(upload, request));
      return send(reply, await answer({ body: request.body, request: toWebRequest(request) }));
    },
  };
}
