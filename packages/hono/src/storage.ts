// Files from your server: list, save, link and delete, and the route that
// lets browsers upload straight to storage:
//
//   app.post("/api/upload", storage.handleUpload((upload, c) => ({ pathname: … })));

import {
  type AllowedUpload,
  createStorage as create,
  type StorageOptions,
  type UploadRequest,
  type Storage as WebStorage,
} from "@multivrs/storage";
import type { Context } from "hono";

export * from "@multivrs/storage";

export interface Storage extends Omit<WebStorage, "handleUpload"> {
  /**
   * Answer uploads from the browser, as the handler of a POST route.
   * `allow` decides who may upload what, and where it goes; throw to refuse.
   */
  handleUpload(
    allow: (upload: UploadRequest, c: Context) => Promise<AllowedUpload> | AllowedUpload,
  ): (c: Context) => Promise<Response>;
}

export function createStorage(options?: StorageOptions): Storage {
  const storage = create(options);
  return {
    ...storage,
    handleUpload: (allow) => (c) => storage.handleUpload((upload) => allow(upload, c))(c.req.raw),
  };
}
