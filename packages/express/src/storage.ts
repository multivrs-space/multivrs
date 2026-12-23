// Files from your server: list, save, link and delete, and the route that
// lets browsers upload straight to storage:
//
//   app.post("/api/upload", storage.handleUpload((upload, req) => ({ pathname: … })));

import {
  type AllowedUpload,
  createStorage as create,
  type StorageOptions,
  type UploadRequest,
  type Storage as WebStorage,
} from "@multivrs/storage";
import type { Request, Response } from "express";
import { bodyOf, send, toWebRequest } from "./web";

export * from "@multivrs/storage";

export interface Storage extends Omit<WebStorage, "handleUpload"> {
  /**
   * Answer uploads from the browser, as the handler of a POST route.
   * `allow` decides who may upload what, and where it goes; throw to refuse.
   */
  handleUpload(
    allow: (upload: UploadRequest, req: Request) => Promise<AllowedUpload> | AllowedUpload,
  ): (req: Request, res: Response) => Promise<void>;
}

export function createStorage(options?: StorageOptions): Storage {
  const storage = create(options);
  return {
    ...storage,
    handleUpload: (allow) => async (req, res) => {
      const answer = storage.handleUpload((upload) => allow(upload, req));
      await send(res, await answer({ body: await bodyOf(req), request: toWebRequest(req) }));
    },
  };
}
