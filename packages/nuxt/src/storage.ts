// Your users' files from Nuxt: createStorage() for your server, and
// useUpload() for uploads straight from the browser. The key that opens
// everything is read from MULTIVRS_PROJECT_KEY, which only your server has.
//
//   // server/api/upload.post.ts
//   export default storage.handleUpload((upload, event) => ({ pathname: … }));

import {
  type AllowedUpload,
  createStorage as create,
  type StorageOptions,
  type UploadRequest,
  type Storage as WebStorage,
} from "@multivrs/storage";
import { defineEventHandler, type EventHandler, type H3Event, toWebRequest } from "h3";

export * from "@multivrs/storage";
export * from "@multivrs/storage/client";
export { type UseUpload, useUpload } from "@multivrs/vue/storage";

export interface Storage extends Omit<WebStorage, "handleUpload"> {
  /**
   * Answer uploads from the browser, as the handler of a POST route.
   * `allow` decides who may upload what, and where it goes; throw to refuse.
   */
  handleUpload(
    allow: (upload: UploadRequest, event: H3Event) => Promise<AllowedUpload> | AllowedUpload,
  ): EventHandler;
}

export function createStorage(options?: StorageOptions): Storage {
  const storage = create(options);
  return {
    ...storage,
    handleUpload: (allow) =>
      defineEventHandler((event) =>
        storage.handleUpload((upload) => allow(upload, event))(toWebRequest(event)),
      ),
  };
}
